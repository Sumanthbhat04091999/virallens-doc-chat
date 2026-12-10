'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { api, ApiError, type ChatResponse, type DocumentSummary, type HistoryTurn } from '@/lib/api';
import { AnswerView, type LiveVersions } from './AnswerView';

export interface ChatMessage {
  id: string;
  question: string;
  /** Set when the question was limited to one document. */
  scope?: { id: string; name: string };
  status: 'pending' | 'done' | 'error' | 'removed';
  response?: ChatResponse;
  error?: string;
}

/** How many earlier question/answer pairs are sent along, so follow-up questions make sense. */
const HISTORY_EXCHANGES = 6;

function historyFrom(messages: ChatMessage[]): HistoryTurn[] {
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

function citesAny(response: ChatResponse | undefined, ids: ReadonlySet<string>): boolean {
  if (!response) return false;
  return [...response.citations, ...response.closest].some((source) => ids.has(source.documentId));
}

/** An answer that only searched a deleted document stays, but stops naming it in its notice. */
function withoutDocuments(response: ChatResponse, ids: ReadonlySet<string>): ChatResponse {
  if (!response.flagged?.some((place) => ids.has(place.documentId))) return response;
  return { ...response, flagged: response.flagged.filter((place) => !ids.has(place.documentId)) };
}

/**
 * Chat state. It lives only in memory: nothing is stored on the server or in the browser, and
 * answers that quote a deleted document are dropped as soon as the deletion is seen.
 */
export function useChat(onSignedOut: () => void) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const deleted = useRef(new Set<string>());

  const update = (id: string, patch: Partial<ChatMessage>) =>
    setMessages((list) => list.map((m) => (m.id === id ? { ...m, ...patch } : m)));

  const ask = async (question: string, scope?: { id: string; name: string }) => {
    const id = crypto.randomUUID();
    const history = historyFrom(messages);
    setMessages((list) => [...list, { id, question, scope, status: 'pending' }]);
    try {
      const response = await api.ask(question, history, scope ? [scope.id] : undefined);
      // The document may have been deleted while the answer was on its way.
      if (citesAny(response, deleted.current)) update(id, { status: 'removed' });
      else update(id, { status: 'done', response: withoutDocuments(response, deleted.current) });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onSignedOut();
        return;
      }
      update(id, {
        status: 'error',
        error: error instanceof ApiError ? error.message : 'Something went wrong. Please try again.',
      });
    }
  };

  const retry = (message: ChatMessage) => {
    setMessages((list) => list.filter((m) => m.id !== message.id));
    void ask(message.question, message.scope);
  };

  const purgeDocuments = useCallback((ids: string[]) => {
    for (const id of ids) deleted.current.add(id);
    const gone = new Set(ids);
    setMessages((list) =>
      list.map((m) => {
        if (citesAny(m.response, gone)) return { ...m, status: 'removed', response: undefined };
        const response = m.response && withoutDocuments(m.response, gone);
        return response === m.response ? m : { ...m, response };
      }),
    );
  }, []);

  const clear = () => setMessages([]);

  return { messages, ask, retry, purgeDocuments, clear };
}

export type Chat = ReturnType<typeof useChat>;

const SUGGESTIONS = [
  'What is this document about? Answer in five points.',
  'What are the key figures in the tables?',
  'Which deadlines or dates are mentioned?',
];

function Thinking() {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
      <span className="flex gap-1" aria-hidden="true">
        <span className="h-2 w-2 animate-bounce rounded-full bg-emerald-500 [animation-delay:-0.3s]" />
        <span className="h-2 w-2 animate-bounce rounded-full bg-emerald-500 [animation-delay:-0.15s]" />
        <span className="h-2 w-2 animate-bounce rounded-full bg-emerald-500" />
      </span>
      Searching your documents and checking every quote…
    </div>
  );
}

export function ChatPanel({ documents, chat }: { documents: DocumentSummary[] | null; chat: Chat }) {
  const [draft, setDraft] = useState('');
  const [scopeId, setScopeId] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const { messages } = chat;

  const searchable = useMemo(() => (documents ?? []).filter((d) => d.current?.searchable), [documents]);
  const live: LiveVersions = useMemo(
    () => new Map((documents ?? []).map((d) => [d.id, d.current?.version ?? null])),
    [documents],
  );
  // A deleted document silently drops out of the scope picker.
  const scopeDoc = searchable.find((d) => d.id === scopeId);
  const pending = messages.some((m) => m.status === 'pending');
  const canAsk = draft.trim().length > 0 && !pending && searchable.length > 0;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, pending]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canAsk) return;
    void chat.ask(draft.trim(), scopeDoc ? { id: scopeDoc.id, name: scopeDoc.name } : undefined);
    setDraft('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-4 py-6">
          {messages.length === 0 && (
            <div className="mt-6 text-center sm:mt-16">
              <h2 className="text-xl font-semibold text-slate-900">Ask your documents</h2>
              <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-slate-600">
                {documents && documents.length === 0
                  ? 'Upload a document to get started. Every answer quotes the exact passage it relies on, or tells you the documents don’t cover it.'
                  : 'Every answer quotes the exact passage it relies on, or tells you plainly that your documents don’t cover it.'}
              </p>
              {searchable.length > 0 && (
                <div className="mt-6 flex flex-wrap justify-center gap-2">
                  {SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => setDraft(suggestion)}
                      className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 hover:border-emerald-300 hover:bg-emerald-50"
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {messages.map((message) => (
            <div key={message.id} className="space-y-3">
              <div className="flex flex-col items-end gap-1">
                <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-slate-900 px-4 py-2.5 text-white">
                  {message.question}
                </div>
                {message.scope && <span className="text-xs text-slate-500">Asked about {message.scope.name}</span>}
              </div>
              {message.status === 'pending' && <Thinking />}
              {message.status === 'done' && message.response && <AnswerView response={message.response} live={live} />}
              {message.status === 'removed' && (
                <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-500">
                  This answer quoted a document that has been deleted, so it was removed.
                </p>
              )}
              {message.status === 'error' && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
                  <span>{message.error}</span>
                  <button
                    type="button"
                    onClick={() => chat.retry(message)}
                    disabled={pending}
                    className="rounded-lg bg-white px-3 py-1.5 font-medium text-rose-800 ring-1 ring-rose-300 hover:bg-rose-100 disabled:opacity-50"
                  >
                    Try again
                  </button>
                </div>
              )}
            </div>
          ))}
          <div ref={endRef} />
        </div>
      </div>

      <form onSubmit={submit} className="shrink-0 border-t border-slate-200 bg-white px-4 py-3">
        <div className="mx-auto max-w-3xl">
          <div className="flex items-end gap-2 rounded-xl border border-slate-300 bg-white p-1.5 focus-within:border-emerald-500 focus-within:ring-2 focus-within:ring-emerald-500/20">
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              maxLength={2000}
              rows={1}
              placeholder={searchable.length ? 'Ask a question about your documents…' : 'Upload a document first…'}
              aria-label="Your question"
              className="field-sizing-content max-h-40 min-h-10 flex-1 resize-none bg-transparent px-2.5 py-2 text-slate-900 outline-none placeholder:text-slate-400"
            />
            <button
              type="submit"
              disabled={!canAsk}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-40"
            >
              Ask
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <label className="flex items-center gap-1.5">
              Search in
              <select
                value={scopeDoc?.id ?? ''}
                onChange={(event) => setScopeId(event.target.value)}
                className="max-w-56 truncate rounded-md border border-slate-300 bg-white px-1.5 py-1 text-slate-700"
              >
                <option value="">All documents ({searchable.length})</option>
                {searchable.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.name}
                  </option>
                ))}
              </select>
            </label>
            <span className="flex items-center gap-3">
              <span className="hidden sm:inline">Enter to send · Shift+Enter for a new line</span>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={chat.clear}
                  disabled={pending}
                  className="font-medium text-slate-600 hover:text-slate-900 disabled:opacity-50"
                >
                  Clear chat
                </button>
              )}
            </span>
          </div>
        </div>
      </form>
    </div>
  );
}
