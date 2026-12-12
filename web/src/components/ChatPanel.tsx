'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { api, ApiError, type DocumentSummary } from '@/lib/api';
import {
  activeSession,
  addMessage,
  citesAny,
  clearSession,
  closeSession,
  historyFrom,
  initialSessions,
  openSession,
  purgeDocuments as purge,
  removeMessage,
  switchSession,
  updateMessage,
  withoutDocuments,
  MAX_SESSIONS,
  type ChatMessage,
  type ChatSession,
  type SessionScope,
  type SessionsState,
} from '@/lib/sessions';
import { AnswerView, type LiveVersions } from './AnswerView';
import type { DialogOptions, DialogResult } from './Dialog';
import { SessionBar } from './SessionBar';

/**
 * Chat sessions. They live only in memory: nothing is stored on the server or in the browser, and
 * a deleted document closes its sessions and removes answers that quote it as soon as the deletion is seen.
 */
export function useSessions(onSignedOut: () => void) {
  // A fixed first id keeps the server prerender and the browser in step; later ids are made in event handlers.
  const [state, setState] = useState<SessionsState>(() => initialSessions('first-session'));
  const [notice, setNotice] = useState<string | null>(null);
  const deleted = useRef(new Set<string>());

  const open = (scope: SessionScope | null) => {
    const next = openSession(state, scope, crypto.randomUUID());
    if (!next) {
      setNotice(`You have ${MAX_SESSIONS} sessions open. Close one to start another.`);
      return;
    }
    setNotice(null);
    setState(next);
  };

  const switchTo = (id: string) => setState((s) => switchSession(s, id));

  const close = (id: string) => {
    setNotice(null);
    const freshId = crypto.randomUUID();
    setState((s) => closeSession(s, id, freshId));
  };

  const clear = (id: string) => setState((s) => clearSession(s, id));

  const ask = async (session: ChatSession, question: string) => {
    const id = crypto.randomUUID();
    const history = historyFrom(session.messages);
    setState((s) => addMessage(s, session.id, { id, question, status: 'pending' }));
    try {
      const response = await api.ask(question, history, session.scope ? [session.scope.id] : undefined);
      // The document may have been deleted while the answer was on its way.
      if (citesAny(response, deleted.current)) setState((s) => updateMessage(s, id, { status: 'removed' }));
      else setState((s) => updateMessage(s, id, { status: 'done', response: withoutDocuments(response, deleted.current) }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onSignedOut();
        return;
      }
      setState((s) =>
        updateMessage(s, id, {
          status: 'error',
          error: error instanceof ApiError ? error.message : 'Something went wrong. Please try again.',
        }),
      );
    }
  };

  const retry = (session: ChatSession, message: ChatMessage) => {
    setState((s) => removeMessage(s, message.id));
    void ask({ ...session, messages: session.messages.filter((m) => m.id !== message.id) }, message.question);
  };

  const purgeDocuments = useCallback((ids: string[]) => {
    for (const id of ids) deleted.current.add(id);
    const freshId = crypto.randomUUID();
    setState((s) => purge(s, ids, freshId));
  }, []);

  return { state, notice, open, switchTo, close, clear, ask, retry, purgeDocuments };
}

export type Sessions = ReturnType<typeof useSessions>;

const SUGGESTIONS = [
  'What is this document about? Answer in five points.',
  'What are the key figures in the tables?',
  'Which deadlines or dates are mentioned?',
];

function Thinking({ scoped }: { scoped: boolean }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
      <span className="flex gap-1" aria-hidden="true">
        <span className="h-2 w-2 animate-bounce rounded-full bg-emerald-500 [animation-delay:-0.3s]" />
        <span className="h-2 w-2 animate-bounce rounded-full bg-emerald-500 [animation-delay:-0.15s]" />
        <span className="h-2 w-2 animate-bounce rounded-full bg-emerald-500" />
      </span>
      {scoped ? 'Searching the document and checking every quote…' : 'Searching your documents and checking every quote…'}
    </div>
  );
}

export function ChatPanel({
  documents,
  chat,
  openDialog,
}: {
  documents: DocumentSummary[] | null;
  chat: Sessions;
  openDialog: (options: DialogOptions) => Promise<DialogResult>;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const endRef = useRef<HTMLDivElement>(null);
  const session = activeSession(chat.state);
  const { messages } = session;
  const draft = drafts[session.id] ?? '';
  const setDraft = (text: string) => setDrafts((all) => ({ ...all, [session.id]: text }));

  const searchable = useMemo(() => (documents ?? []).filter((d) => d.current?.searchable), [documents]);
  const live: LiveVersions = useMemo(
    () => new Map((documents ?? []).map((d) => [d.id, d.current?.version ?? null])),
    [documents],
  );
  // The session's document, while it can be searched (it may be waiting for a re-upload).
  const scopeDoc = session.scope ? searchable.find((d) => d.id === session.scope!.id) : undefined;
  const scopeName = scopeDoc?.name ?? session.scope?.name;
  const ready = session.scope ? Boolean(scopeDoc) : searchable.length > 0;
  const pending = messages.some((m) => m.status === 'pending');
  const canAsk = draft.trim().length > 0 && !pending && ready;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, pending, session.id]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canAsk) return;
    void chat.ask(session, draft.trim());
    setDraft('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const closeTab = async (target: ChatSession, label: string) => {
    if (target.messages.length > 0) {
      const choice = await openDialog({
        title: `Close the session “${label}”?`,
        body: 'Its questions and answers are not saved anywhere, so they will be gone. Your documents are not affected.',
        actions: [
          { label: 'Cancel', value: 'cancel', tone: 'neutral' },
          { label: 'Close session', value: 'close', tone: 'primary' },
        ],
      });
      if (choice.value !== 'close') return;
    }
    setDrafts((all) => {
      const rest = { ...all };
      delete rest[target.id];
      return rest;
    });
    chat.close(target.id);
  };

  let placeholder = 'Ask a question about your documents…';
  if (session.scope) {
    placeholder = scopeDoc ? `Ask a question about ${scopeDoc.name}…` : 'This document can’t be searched right now…';
  } else if (searchable.length === 0) {
    placeholder = 'Upload a document first…';
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SessionBar
        sessions={chat.state.sessions}
        activeId={session.id}
        searchable={searchable}
        notice={chat.notice}
        onSwitch={chat.switchTo}
        onClose={(target, label) => void closeTab(target, label)}
        onOpen={chat.open}
      />
      <div className="min-h-0 flex-1 overflow-y-auto" role="tabpanel" aria-label="Session conversation">
        <div className="mx-auto max-w-3xl space-y-6 px-4 py-6">
          {messages.length === 0 && (
            <div className="mt-6 text-center sm:mt-16">
              <h2 className="text-xl font-semibold text-slate-900 [overflow-wrap:anywhere]">
                {session.scope ? `Ask about ${scopeName}` : 'Ask your documents'}
              </h2>
              <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-slate-600">
                {session.scope
                  ? scopeDoc
                    ? 'This session searches only this document. Every answer quotes the exact passage it relies on. Use “New session” to ask about another document without leaving this one.'
                    : 'This document can’t be searched right now. Upload it again to keep asking about it here.'
                  : documents && documents.length === 0
                    ? 'Upload a document to get started. Every answer quotes the exact passage it relies on, or tells you the documents don’t cover it.'
                    : 'Every answer quotes the exact passage it relies on, or tells you plainly that your documents don’t cover it.'}
              </p>
              {ready && (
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
              </div>
              {message.status === 'pending' && <Thinking scoped={Boolean(session.scope)} />}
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
                    onClick={() => chat.retry(session, message)}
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
              placeholder={placeholder}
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
            <span className="min-w-0 truncate" title={scopeName}>
              {session.scope ? `Searching only ${scopeName}` : `Searching all documents (${searchable.length})`}
            </span>
            <span className="flex items-center gap-3">
              <span className="hidden sm:inline">Enter to send · Shift+Enter for a new line</span>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => chat.clear(session.id)}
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
