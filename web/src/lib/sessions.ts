/**
 * Chat sessions. Each session is a separate conversation about one document, or about all of them,
 * with its own answers and its own follow-up history. Sessions live only in memory: nothing is stored
 * on the server or in the browser, and a deleted document takes its sessions and quoting answers with it.
 *
 * Everything here is a pure function of the state, so the rules can be tested without React.
 */
import type { ChatResponse, HistoryTurn } from './api';

export interface ChatMessage {
  id: string;
  question: string;
  status: 'pending' | 'done' | 'error' | 'removed';
  response?: ChatResponse;
  error?: string;
}

/** The document a session is about; null means all documents. */
export interface SessionScope {
  id: string;
  name: string;
}

export interface ChatSession {
  id: string;
  scope: SessionScope | null;
  messages: ChatMessage[];
}

export interface SessionsState {
  sessions: ChatSession[];
  activeId: string;
}

/** Enough to keep several documents open side by side without holding many answers in memory. */
export const MAX_SESSIONS = 10;

/** How many earlier question/answer pairs are sent along, so follow-up questions make sense. */
const HISTORY_EXCHANGES = 6;

const newSession = (id: string, scope: SessionScope | null): ChatSession => ({ id, scope, messages: [] });

export function initialSessions(id: string): SessionsState {
  return { sessions: [newSession(id, null)], activeId: id };
}

export function activeSession(state: SessionsState): ChatSession {
  return state.sessions.find((s) => s.id === state.activeId) ?? state.sessions[0]!;
}

const sameScope = (a: SessionScope | null, b: SessionScope | null) => (a?.id ?? null) === (b?.id ?? null);

/**
 * Starts a session about `scope` and makes it active. The current session is left as it is. An empty
 * session about the same document is reused rather than duplicated. Returns null when the limit is reached.
 */
export function openSession(state: SessionsState, scope: SessionScope | null, id: string): SessionsState | null {
  const empty = state.sessions.find((s) => s.messages.length === 0 && sameScope(s.scope, scope));
  if (empty) return { ...state, activeId: empty.id };
  if (state.sessions.length >= MAX_SESSIONS) return null;
  return { sessions: [...state.sessions, newSession(id, scope)], activeId: id };
}

export function switchSession(state: SessionsState, id: string): SessionsState {
  return state.sessions.some((s) => s.id === id) ? { ...state, activeId: id } : state;
}

/** Closes a session. The neighbour takes over if it was active; closing the last one leaves a fresh "all documents" session. */
export function closeSession(state: SessionsState, id: string, freshId: string): SessionsState {
  const index = state.sessions.findIndex((s) => s.id === id);
  if (index === -1) return state;
  const sessions = state.sessions.filter((s) => s.id !== id);
  if (sessions.length === 0) return initialSessions(freshId);
  if (state.activeId !== id) return { ...state, sessions };
  return { sessions, activeId: sessions[Math.min(index, sessions.length - 1)]!.id };
}

export function clearSession(state: SessionsState, id: string): SessionsState {
  return mapSessions(state, (s) => (s.id === id ? { ...s, messages: [] } : s));
}

export function addMessage(state: SessionsState, sessionId: string, message: ChatMessage): SessionsState {
  return mapSessions(state, (s) => (s.id === sessionId ? { ...s, messages: [...s.messages, message] } : s));
}

/** Updates a message wherever it is; an answer lands in the session it was asked in, even after a switch. */
export function updateMessage(state: SessionsState, messageId: string, patch: Partial<ChatMessage>): SessionsState {
  return mapSessions(state, (s) =>
    s.messages.some((m) => m.id === messageId)
      ? { ...s, messages: s.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)) }
      : s,
  );
}

export function removeMessage(state: SessionsState, messageId: string): SessionsState {
  return mapSessions(state, (s) =>
    s.messages.some((m) => m.id === messageId) ? { ...s, messages: s.messages.filter((m) => m.id !== messageId) } : s,
  );
}

export function citesAny(response: ChatResponse | undefined, ids: ReadonlySet<string>): boolean {
  if (!response) return false;
  return [...response.citations, ...response.closest].some((source) => ids.has(source.documentId));
}

/** An answer that only searched a deleted document stays, but stops naming it in its notice. */
export function withoutDocuments(response: ChatResponse, ids: ReadonlySet<string>): ChatResponse {
  if (!response.flagged?.some((place) => ids.has(place.documentId))) return response;
  return { ...response, flagged: response.flagged.filter((place) => !ids.has(place.documentId)) };
}

/**
 * Applies deleted documents: sessions about them close, and answers elsewhere that quote them are removed.
 * `freshId` is used only if every session closes.
 */
export function purgeDocuments(state: SessionsState, ids: readonly string[], freshId: string): SessionsState {
  const gone = new Set(ids);
  let next = state;
  for (const session of state.sessions) {
    if (session.scope && gone.has(session.scope.id)) next = closeSession(next, session.id, freshId);
  }
  return mapSessions(next, (s) => {
    let changed = false;
    const messages = s.messages.map((m) => {
      if (citesAny(m.response, gone)) {
        changed = true;
        return { ...m, status: 'removed' as const, response: undefined };
      }
      const response = m.response && withoutDocuments(m.response, gone);
      if (response === m.response) return m;
      changed = true;
      return { ...m, response };
    });
    return changed ? { ...s, messages } : s;
  });
}

/** The follow-up context for a question: earlier answers from the same session only. */
export function historyFrom(messages: ChatMessage[]): HistoryTurn[] {
  const turns: HistoryTurn[] = [];
  const done = messages.filter((m) => m.status === 'done' && m.response && m.response.status !== 'no_documents');
  for (const message of done.slice(-HISTORY_EXCHANGES)) {
    const response = message.response!;
    const answered = response.status === 'answered' || response.status === 'partial';
    turns.push({ role: 'user', text: message.question.slice(0, 2000) });
    turns.push({
      role: 'assistant',
      text: answered ? response.answer.replace(/\s*\[\d+\]/g, '').slice(0, 2000) : 'Not found in the documents.',
    });
  }
  return turns;
}

/** Tab labels: the document's current name, numbered when several sessions are about the same document. */
export function sessionLabels(
  sessions: ChatSession[],
  currentName: (documentId: string) => string | undefined,
): Map<string, string> {
  const labels = new Map<string, string>();
  const seen = new Map<string, number>();
  const totals = new Map<string, number>();
  for (const s of sessions) totals.set(s.scope?.id ?? '', (totals.get(s.scope?.id ?? '') ?? 0) + 1);
  for (const s of sessions) {
    const key = s.scope?.id ?? '';
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    const name = s.scope ? (currentName(s.scope.id) ?? s.scope.name) : 'All documents';
    labels.set(s.id, (totals.get(key) ?? 0) > 1 ? `${name} (${n})` : name);
  }
  return labels;
}

function mapSessions(state: SessionsState, fn: (s: ChatSession) => ChatSession): SessionsState {
  let changed = false;
  const sessions = state.sessions.map((s) => {
    const next = fn(s);
    if (next !== s) changed = true;
    return next;
  });
  return changed ? { ...state, sessions } : state;
}
