'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { DocumentSummary } from '@/lib/api';
import { MAX_SESSIONS, sessionLabels, type ChatSession, type SessionScope } from '@/lib/sessions';

/** Tabs for the open chat sessions, and a menu to start a session with another document. */
export function SessionBar({
  sessions,
  activeId,
  searchable,
  notice,
  onSwitch,
  onClose,
  onOpen,
}: {
  sessions: ChatSession[];
  activeId: string;
  searchable: DocumentSummary[];
  notice: string | null;
  onSwitch: (id: string) => void;
  onClose: (session: ChatSession, label: string) => void;
  onOpen: (scope: SessionScope | null) => void;
}) {
  const labels = sessionLabels(sessions, (id) => searchable.find((d) => d.id === id)?.name);
  const only = sessions.length === 1 && !sessions[0]!.scope && sessions[0]!.messages.length === 0;
  const activeTab = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId]);

  return (
    <div className="shrink-0 border-b border-slate-200 bg-white px-3 py-2">
      <div className="flex items-center gap-2">
        <div role="tablist" aria-label="Chat sessions" className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {sessions.map((session) => {
            const active = session.id === activeId;
            const label = labels.get(session.id) ?? 'Session';
            const pending = session.messages.some((m) => m.status === 'pending');
            return (
              <div
                key={session.id}
                className={`flex shrink-0 items-center rounded-lg text-sm ${
                  active ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <button
                  ref={active ? activeTab : undefined}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSwitch(session.id)}
                  title={session.scope ? `Session about ${label}` : 'Session about all your documents'}
                  className={`flex max-w-52 items-center gap-1.5 py-1.5 pl-3 ${only ? 'pr-3' : 'pr-1'}`}
                >
                  {pending && (
                    <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-400" aria-label="Answering" />
                  )}
                  <span className="truncate">{label}</span>
                </button>
                {!only && (
                  <button
                    type="button"
                    onClick={() => onClose(session, label)}
                    aria-label={`Close session ${label}`}
                    className={`rounded-md px-2 py-1.5 leading-none ${
                      active ? 'text-slate-300 hover:text-white' : 'text-slate-400 hover:text-slate-800'
                    }`}
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <NewSessionMenu searchable={searchable} full={sessions.length >= MAX_SESSIONS} onOpen={onOpen} />
      </div>
      {notice && (
        <p role="status" className="mt-1.5 text-xs text-amber-800">
          {notice}
        </p>
      )}
    </div>
  );
}

function NewSessionMenu({
  searchable,
  full,
  onOpen,
}: {
  searchable: DocumentSummary[];
  full: boolean;
  onOpen: (scope: SessionScope | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);

  const choose = (scope: SessionScope | null) => {
    setOpen(false);
    onOpen(scope);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      setOpen(false);
      toggle.current?.focus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    items[(index + step + items.length) % items.length]?.focus();
  };

  return (
    <div ref={root} className="relative shrink-0" onKeyDown={onKeyDown}>
      <button
        ref={toggle}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="rounded-lg px-2.5 py-1.5 text-sm font-medium text-emerald-700 hover:bg-emerald-50"
      >
        + New session
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label="Start a session with"
          className="absolute right-0 top-full z-20 mt-1 w-72 rounded-xl border border-slate-200 bg-white p-1 shadow-lg"
        >
          <p className="px-3 pb-1 pt-2 text-xs font-medium text-slate-500">Start a session with</p>
          {full ? (
            <p className="px-3 py-2 text-sm text-slate-600">
              You have {MAX_SESSIONS} sessions open. Close one to start another.
            </p>
          ) : searchable.length === 0 ? (
            <p className="px-3 py-2 text-sm text-slate-600">Upload a document first.</p>
          ) : (
            <div className="max-h-72 overflow-y-auto">
              <MenuItem onClick={() => choose(null)}>{`All documents (${searchable.length})`}</MenuItem>
              {searchable.map((doc) => (
                <MenuItem key={doc.id} title={doc.name} onClick={() => choose({ id: doc.id, name: doc.name })}>
                  {doc.name}
                </MenuItem>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MenuItem({ children, title, onClick }: { children: string; title?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      title={title}
      onClick={onClick}
      className="block w-full truncate rounded-lg px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none"
    >
      {children}
    </button>
  );
}
