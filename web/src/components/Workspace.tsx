'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type DocumentSummary, type User } from '@/lib/api';
import { ChatPanel, useSessions } from './ChatPanel';
import { useDialog } from './Dialog';
import { DocumentsPanel } from './DocumentsPanel';
import { Logo } from './Logo';

export function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [documents, setDocuments] = useState<DocumentSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialog, openDialog] = useDialog();
  const lastDocuments = useRef<DocumentSummary[] | null>(null);

  const signedOut = useCallback(() => router.replace('/login'), [router]);
  const chat = useSessions(signedOut);
  const { purgeDocuments } = chat;

  const refresh = useCallback(async () => {
    try {
      const { documents: next } = await api.listDocuments();
      // Documents that disappeared (deleted here or in another tab) take their answers with them.
      const gone = (lastDocuments.current ?? []).filter((d) => !next.some((n) => n.id === d.id)).map((d) => d.id);
      lastDocuments.current = next;
      if (gone.length) purgeDocuments(gone);
      setDocuments(next);
      setLoadError(null);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return signedOut();
      setLoadError(error instanceof ApiError ? error.message : 'Could not load your documents.');
    }
  }, [purgeDocuments, signedOut]);

  useEffect(() => {
    let active = true;
    api
      .me()
      .then(({ user: me }) => {
        if (!active) return;
        if (!me) return router.replace('/login');
        setUser(me);
        void refresh();
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof ApiError && error.status === 401) router.replace('/login');
        else setStartError(error instanceof ApiError ? error.message : 'Could not reach the server.');
      });
    return () => {
      active = false;
    };
  }, [refresh, router]);

  const onDeleted = useCallback(
    (documentId: string) => {
      purgeDocuments([documentId]);
      lastDocuments.current = lastDocuments.current?.filter((d) => d.id !== documentId) ?? null;
      setDocuments((list) => list?.filter((d) => d.id !== documentId) ?? null);
    },
    [purgeDocuments],
  );

  async function signOut() {
    await api.logout().catch(() => undefined);
    router.replace('/');
  }

  async function deleteAccount() {
    const choice = await openDialog({
      title: 'Delete your account?',
      body: 'This permanently deletes your account and every document, version, passage and embedding in it. It cannot be undone.',
      input: { label: 'Enter your password to confirm', type: 'password' },
      actions: [
        { label: 'Cancel', value: 'cancel', tone: 'neutral' },
        { label: 'Delete everything', value: 'delete', tone: 'danger' },
      ],
    });
    if (choice.value !== 'delete') return;
    try {
      await api.deleteAccount(choice.input);
      router.replace('/');
    } catch (error) {
      await openDialog({
        title: 'Your account was not deleted',
        body: error instanceof ApiError ? error.message : 'Something went wrong. Please try again.',
        actions: [{ label: 'OK', value: 'ok', tone: 'primary' }],
      });
    }
  }

  if (!user) {
    return (
      <main className="flex flex-1 items-center justify-center p-6 text-sm text-slate-600">
        {startError ? (
          <p className="text-center">
            {startError}
            <br />
            <button type="button" onClick={() => window.location.reload()} className="mt-3 font-medium underline">
              Try again
            </button>
          </p>
        ) : (
          'Loading your workspace…'
        )}
      </main>
    );
  }

  return (
    <div className="flex h-dvh flex-col">
      {dialog}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4">
        <Link href="/app" aria-label="Sourced">
          <Logo />
        </Link>
        <div className="flex min-w-0 items-center gap-1 text-sm">
          <span className="hidden truncate px-2 text-slate-500 sm:inline" title={user.email}>
            {user.email}
          </span>
          <button
            type="button"
            onClick={() => void deleteAccount()}
            className="rounded-lg px-2.5 py-1.5 text-rose-700 hover:bg-rose-50"
          >
            Delete account
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            className="rounded-lg px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100"
          >
            Sign out
          </button>
        </div>
      </header>
      <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[22rem_minmax(0,1fr)] lg:grid-rows-1">
        <aside className="max-h-[40dvh] overflow-y-auto border-b border-slate-200 bg-white lg:max-h-none lg:border-b-0 lg:border-r">
          <DocumentsPanel
            documents={documents}
            loadError={loadError}
            onChanged={refresh}
            onDeleted={onDeleted}
            onOpenSession={(doc) => chat.open({ id: doc.id, name: doc.name })}
            onSignedOut={signedOut}
            openDialog={openDialog}
          />
        </aside>
        <main className="flex min-h-0 flex-col">
          <ChatPanel documents={documents} chat={chat} openDialog={openDialog} />
        </main>
      </div>
    </div>
  );
}
