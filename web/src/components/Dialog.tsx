'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

export interface DialogAction {
  label: string;
  value: string;
  tone?: 'primary' | 'danger' | 'neutral';
}

export interface DialogOptions {
  title: string;
  body?: ReactNode;
  actions: DialogAction[];
  /** Optional input shown above the buttons (e.g. a password confirmation). */
  input?: { label: string; type: 'password' | 'text' };
}

export interface DialogResult {
  value: string | null;
  input: string;
}

const toneClass: Record<NonNullable<DialogAction['tone']>, string> = {
  primary: 'bg-slate-900 text-white hover:bg-slate-700',
  danger: 'bg-rose-600 text-white hover:bg-rose-700',
  neutral: 'bg-white text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50',
};

/** Promise-based modal: `const result = await ask({...})`. Escape or the backdrop cancels. */
export function useDialog(): [ReactNode, (options: DialogOptions) => Promise<DialogResult>] {
  const [options, setOptions] = useState<DialogOptions | null>(null);
  const [input, setInput] = useState('');
  const resolver = useRef<((result: DialogResult) => void) | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const open = useCallback((next: DialogOptions) => {
    setInput('');
    setOptions(next);
    return new Promise<DialogResult>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const close = useCallback(
    (value: string | null) => {
      resolver.current?.({ value, input });
      resolver.current = null;
      setOptions(null);
    },
    [input],
  );

  useEffect(() => {
    if (!options) return;
    inputRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [options, close]);

  const element = options ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => close(null)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dialog-title"
        className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="dialog-title" className="text-lg font-semibold text-slate-900">
          {options.title}
        </h2>
        {options.body && <div className="mt-2 text-sm leading-relaxed text-slate-600">{options.body}</div>}
        {options.input && (
          <label className="mt-4 block">
            <span className="text-sm font-medium text-slate-700">{options.input.label}</span>
            <input
              ref={inputRef}
              type={options.input.type}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                const primary = options.actions.find((a) => a.tone !== 'neutral');
                if (event.key === 'Enter' && primary) close(primary.value);
              }}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
            />
          </label>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          {options.actions.map((action) => (
            <button
              key={action.value}
              type="button"
              onClick={() => close(action.value)}
              className={`rounded-lg px-4 py-2 text-sm font-medium ${toneClass[action.tone ?? 'neutral']}`}
            >
              {action.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  ) : null;

  return [element, open];
}
