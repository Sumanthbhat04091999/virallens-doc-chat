import { describe, expect, it } from 'vitest';
import type { ChatResponse } from './api';
import {
  activeSession,
  addMessage,
  clearSession,
  closeSession,
  historyFrom,
  initialSessions,
  MAX_SESSIONS,
  openSession,
  purgeDocuments,
  sessionLabels,
  switchSession,
  updateMessage,
  type ChatMessage,
  type SessionsState,
} from './sessions';

const report = { id: 'doc-report', name: 'report.pdf' };
const policy = { id: 'doc-policy', name: 'policy.pdf' };

function answer(documentId: string, text = 'An answer [1]'): ChatResponse {
  return {
    status: 'answered',
    answer: text,
    citations: [
      { n: 1, quote: 'q', documentId, documentName: documentId, version: 1, locator: 'page 1', passage: 'q', flagged: false },
    ],
    closest: [],
    notices: [],
  };
}

const done = (id: string, documentId: string, question = 'Q?'): ChatMessage => ({
  id,
  question,
  status: 'done',
  response: answer(documentId),
});

/** All documents (s0) with one answer, plus a session about the report (s1) with one answer. */
function twoSessions(): SessionsState {
  let state = addMessage(initialSessions('s0'), 's0', done('m0', report.id, 'All?'));
  state = openSession(state, report, 's1')!;
  return addMessage(state, 's1', done('m1', report.id, 'Report?'));
}

describe('chat sessions', () => {
  it('starts with one empty session about all documents', () => {
    const state = initialSessions('s0');
    expect(state.sessions).toEqual([{ id: 's0', scope: null, messages: [] }]);
    expect(activeSession(state).id).toBe('s0');
  });

  it('opens a session about another document without touching the current one', () => {
    const before = addMessage(initialSessions('s0'), 's0', done('m0', report.id));
    const after = openSession(before, policy, 's1')!;
    expect(after.activeId).toBe('s1');
    expect(activeSession(after)).toEqual({ id: 's1', scope: policy, messages: [] });
    expect(after.sessions[0]).toBe(before.sessions[0]);
  });

  it('reuses an empty session about the same document instead of duplicating it', () => {
    let state = openSession(initialSessions('s0'), report, 's1')!;
    state = switchSession(state, 's0');
    state = openSession(state, report, 's2')!;
    expect(state.sessions.map((s) => s.id)).toEqual(['s0', 's1']);
    expect(state.activeId).toBe('s1');
  });

  it('opens a second session about a document once the first has answers', () => {
    const state = openSession(twoSessions(), report, 's2')!;
    expect(state.sessions.map((s) => s.id)).toEqual(['s0', 's1', 's2']);
  });

  it('stops at the session limit', () => {
    let state = initialSessions('s0');
    for (let i = 1; i < MAX_SESSIONS; i++) {
      state = addMessage(openSession(state, report, `s${i}`)!, `s${i}`, done(`m${i}`, report.id));
    }
    expect(state.sessions).toHaveLength(MAX_SESSIONS);
    expect(openSession(state, policy, 'extra')).toBeNull();
  });

  it('switches between sessions and ignores unknown ids', () => {
    const state = twoSessions();
    expect(switchSession(state, 's0').activeId).toBe('s0');
    expect(switchSession(state, 'nope')).toBe(state);
  });

  it('delivers an answer to the session it was asked in, even after switching away', () => {
    let state = addMessage(twoSessions(), 's1', { id: 'm2', question: 'Later?', status: 'pending' });
    state = switchSession(state, 's0');
    state = updateMessage(state, 'm2', { status: 'done', response: answer(report.id) });
    expect(state.sessions[1]!.messages.map((m) => [m.id, m.status])).toEqual([
      ['m1', 'done'],
      ['m2', 'done'],
    ]);
    expect(state.sessions[0]!.messages.map((m) => m.id)).toEqual(['m0']);
    expect(state.activeId).toBe('s0');
  });

  it('keeps follow-up history separate per session', () => {
    const state = twoSessions();
    expect(historyFrom(state.sessions[0]!.messages).map((t) => t.text)).toEqual(['All?', 'An answer']);
    expect(historyFrom(state.sessions[1]!.messages).map((t) => t.text)).toEqual(['Report?', 'An answer']);
  });

  it('clears only the chosen session', () => {
    const state = clearSession(twoSessions(), 's1');
    expect(state.sessions[1]!.messages).toEqual([]);
    expect(state.sessions[0]!.messages).toHaveLength(1);
  });

  it('closes a session and hands over to its neighbour', () => {
    let state = openSession(twoSessions(), policy, 's2')!;
    state = switchSession(state, 's1');
    state = closeSession(state, 's1', 'fresh');
    expect(state.sessions.map((s) => s.id)).toEqual(['s0', 's2']);
    expect(state.activeId).toBe('s2');
    expect(closeSession(state, 's0', 'fresh').activeId).toBe('s2');
  });

  it('leaves a fresh all-documents session when the last one closes', () => {
    const state = closeSession(openSession(initialSessions('s0'), report, 's1')!, 's0', 'x');
    expect(closeSession(state, 's1', 'fresh')).toEqual(initialSessions('fresh'));
  });

  it('closes the sessions of a deleted document and removes answers quoting it elsewhere', () => {
    let state = addMessage(twoSessions(), 's0', done('m2', policy.id));
    state = purgeDocuments(state, [report.id], 'fresh');
    expect(state.sessions.map((s) => s.id)).toEqual(['s0']);
    expect(state.activeId).toBe('s0');
    expect(state.sessions[0]!.messages.map((m) => [m.id, m.status])).toEqual([
      ['m0', 'removed'],
      ['m2', 'done'],
    ]);
    expect(state.sessions[0]!.messages[0]!.response).toBeUndefined();
  });

  it('stops naming a deleted document in a flagged notice that stays', () => {
    const response: ChatResponse = {
      ...answer(policy.id),
      flagged: [
        { documentId: report.id, documentName: 'report.pdf', locator: 'page 2' },
        { documentId: policy.id, documentName: 'policy.pdf', locator: 'page 1' },
      ],
    };
    let state = addMessage(initialSessions('s0'), 's0', { id: 'm0', question: 'Q?', status: 'done', response });
    state = purgeDocuments(state, [report.id], 'fresh');
    expect(state.sessions[0]!.messages[0]!.response!.flagged).toEqual([response.flagged![1]]);
  });

  it('leaves the state untouched when a deletion affects nothing', () => {
    const state = twoSessions();
    expect(purgeDocuments(state, ['other'], 'fresh')).toBe(state);
  });

  it('labels sessions by the document’s current name and numbers repeats', () => {
    const state = openSession(twoSessions(), report, 's2')!;
    const labels = sessionLabels(state.sessions, (id) => (id === report.id ? 'report v2.pdf' : undefined));
    expect([...labels.values()]).toEqual(['All documents', 'report v2.pdf (1)', 'report v2.pdf (2)']);
    expect(sessionLabels(state.sessions, () => undefined).get('s1')).toBe('report.pdf (1)');
  });
});
