'use client';

import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { api, ApiError, type DocumentSummary } from '@/lib/api';
import { ACCEPTED_EXTENSIONS, checkFile, ExtractError } from '@/lib/extract';
import { uploadDocument, type UploadProgress, type UploadResult } from '@/lib/upload';
import type { DialogOptions, DialogResult } from './Dialog';

type JobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

interface Job {
  id: string;
  file: File;
  /** Upload as the next version of this document. */
  replace?: { id: string; name: string };
  state: JobState;
  progress?: UploadProgress;
  /** The document the upload is going into, once the server has created the version. */
  documentId?: string;
  message?: string;
}

interface RunningUpload {
  jobId: string;
  replaceId?: string;
  documentId?: string;
  controller: AbortController;
}

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

function percent(progress?: UploadProgress): number {
  if (!progress || progress.total === 0) return 2;
  const share = progress.done / progress.total;
  if (progress.phase === 'reading') return 2 + share * 18;
  if (progress.phase === 'finishing') return 97;
  return 20 + share * 75;
}

function progressText(job: Job): string {
  const p = job.progress;
  if (job.state === 'queued') return 'Waiting for the upload ahead of it…';
  if (!p) return 'Starting…';
  switch (p.phase) {
    case 'reading':
      return p.total > 1 ? `Reading page ${p.done} of ${p.total} in your browser…` : 'Reading the file in your browser…';
    case 'indexing':
      return `Indexing: ${p.done} of ${p.total} done`;
    case 'waiting':
      return `Free AI tier is busy. Continuing in ${p.waitSeconds ?? 0} s (${p.done} of ${p.total} done)`;
    case 'finishing':
      return 'Making it live…';
  }
}

function resultText(file: File, result: UploadResult): string {
  const unit = result.locatorKind === 'page' ? 'page' : 'section';
  const parts = [
    result.replacedVersion
      ? `${file.name} is now version ${result.version}. Version ${result.replacedVersion} and all of its passages were deleted.`
      : `${file.name} is ready (${plural(result.pageCount, unit)}).`,
  ];
  if (result.flaggedChunks === 1) {
    parts.push('1 passage contains text that looks like instructions to an AI. It is kept as content, flagged, and never followed.');
  } else if (result.flaggedChunks > 1) {
    parts.push(
      `${plural(result.flaggedChunks, 'passage')} contain text that looks like instructions to an AI. They are kept as content, flagged, and never followed.`,
    );
  }
  if (result.emptyPages > 0) {
    parts.push(`${plural(result.emptyPages, unit)} had no selectable text (scanned images?) and were skipped.`);
  }
  return parts.join(' ');
}

function errorText(error: unknown): string {
  if (error instanceof ExtractError || error instanceof ApiError) return error.message;
  return 'The upload failed. Please try again.';
}

export function DocumentsPanel({
  documents,
  loadError,
  onChanged,
  onDeleted,
  onOpenSession,
  onSignedOut,
  openDialog,
}: {
  documents: DocumentSummary[] | null;
  loadError: string | null;
  onChanged: () => Promise<void>;
  onDeleted: (documentId: string) => void;
  /** Starts a chat session about this one document. */
  onOpenSession: (doc: DocumentSummary) => void;
  onSignedOut: () => void;
  openDialog: (options: DialogOptions) => Promise<DialogResult>;
}) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [dragging, setDragging] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const addInput = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<{ id: string; name: string } | null>(null);
  // The queue runs outside React's render cycle: one upload at a time, in the order added.
  const waiting = useRef<Job[]>([]);
  const running = useRef<RunningUpload | null>(null);
  const callbacks = useRef({ onChanged, onSignedOut });

  useEffect(() => {
    callbacks.current = { onChanged, onSignedOut };
  });

  const busy = jobs.some((job) => job.state === 'queued' || job.state === 'running');
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  const patch = (id: string, change: Partial<Job>) =>
    setJobs((list) => list.map((job) => (job.id === id ? { ...job, ...change } : job)));

  async function pump() {
    if (running.current) return;
    let job: Job | undefined;
    while ((job = waiting.current.shift())) {
      const controller = new AbortController();
      const run: RunningUpload = { jobId: job.id, replaceId: job.replace?.id, controller };
      running.current = run;
      const id = job.id;
      patch(id, { state: 'running' });
      try {
        const result = await uploadDocument(job.file, {
          replaceDocumentId: job.replace?.id,
          signal: controller.signal,
          onProgress: (progress) => patch(id, { progress }),
          onStarted: ({ documentId }) => {
            run.documentId = documentId;
            patch(id, { documentId });
          },
        });
        patch(id, { state: 'done', message: resultText(job.file, result) });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          callbacks.current.onSignedOut();
          return;
        }
        if (controller.signal.aborted) patch(id, { state: 'cancelled', message: `${job.file.name}: upload cancelled.` });
        else patch(id, { state: 'failed', message: `${job.file.name}: ${errorText(error)}` });
      } finally {
        running.current = null;
      }
      await callbacks.current.onChanged();
    }
  }

  function enqueue(file: File, replace?: { id: string; name: string }) {
    const job: Job = { id: crypto.randomUUID(), file, replace, state: 'queued' };
    try {
      checkFile(file);
    } catch (error) {
      setJobs((list) => [...list, { ...job, state: 'failed', message: `${file.name}: ${errorText(error)}` }]);
      return;
    }
    setJobs((list) => [...list, job]);
    waiting.current.push(job);
    void pump();
  }

  async function addFiles(files: File[]) {
    for (const file of files) {
      const existing = (documents ?? []).find(
        (doc) => doc.current && doc.name.toLowerCase() === file.name.toLowerCase(),
      );
      if (!existing?.current) {
        enqueue(file);
        continue;
      }
      const choice = await openDialog({
        title: `“${existing.name}” is already uploaded`,
        body: (
          <>
            Upload this file as <strong>version {existing.current.version + 1}</strong>? It replaces version{' '}
            {existing.current.version} as soon as it is fully indexed, and the old version’s passages are deleted then.
            Until that moment, answers keep using version {existing.current.version}.
          </>
        ),
        actions: [
          { label: 'Cancel', value: 'cancel', tone: 'neutral' },
          { label: 'Keep both', value: 'both', tone: 'neutral' },
          { label: 'Replace with new version', value: 'replace', tone: 'primary' },
        ],
      });
      if (choice.value === 'replace') enqueue(file, { id: existing.id, name: existing.name });
      else if (choice.value === 'both') enqueue(file);
    }
  }

  function onPickFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    void addFiles(files);
  }

  function onPickVersion(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    const target = replaceTarget.current;
    replaceTarget.current = null;
    if (file && target) enqueue(file, target);
  }

  function pickNewVersion(doc: DocumentSummary) {
    replaceTarget.current = { id: doc.id, name: doc.name };
    versionInput.current?.click();
  }

  function cancel(job: Job) {
    if (running.current?.jobId === job.id) {
      running.current.controller.abort();
      return;
    }
    waiting.current = waiting.current.filter((j) => j.id !== job.id);
    patch(job.id, { state: 'cancelled', message: `${job.file.name}: upload cancelled.` });
  }

  async function remove(doc: DocumentSummary) {
    const choice = await openDialog({
      title: `Delete “${doc.name}”?`,
      body: 'This permanently deletes the document, every version of it, and all of its passages and embeddings. Its chat sessions close, and answers in other sessions that quote it are removed too. This cannot be undone.',
      actions: [
        { label: 'Cancel', value: 'cancel', tone: 'neutral' },
        { label: 'Delete permanently', value: 'delete', tone: 'danger' },
      ],
    });
    if (choice.value !== 'delete') return;
    // Stop any upload into this document first, so nothing is written after the delete.
    const run = running.current;
    if (run && (run.documentId === doc.id || run.replaceId === doc.id)) run.controller.abort();
    setDeleting(doc.id);
    try {
      await api.deleteDocument(doc.id);
      onDeleted(doc.id);
      // Finished upload messages would still name a document that no longer exists.
      setJobs((list) =>
        list.filter((job) => job.state === 'queued' || job.state === 'running' || (job.documentId ?? job.replace?.id) !== doc.id),
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return onSignedOut();
      if (!(error instanceof ApiError && error.status === 404)) {
        await openDialog({
          title: 'Could not delete the document',
          body: errorText(error),
          actions: [{ label: 'OK', value: 'ok', tone: 'primary' }],
        });
      }
    } finally {
      setDeleting(null);
    }
    await onChanged();
  }

  async function discard(doc: DocumentSummary) {
    if (!doc.upload) return;
    await api.cancelUpload(doc.upload.versionId).catch(() => undefined);
    await onChanged();
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    void addFiles(Array.from(event.dataTransfer.files));
  }

  const activeJobs = jobs.filter((job) => job.state === 'queued' || job.state === 'running');
  const finishedJobs = jobs.filter((job) => job.state !== 'queued' && job.state !== 'running');
  const uploadingInto = new Set(activeJobs.map((job) => job.documentId ?? job.replace?.id).filter(Boolean));

  return (
    <div
      className="flex flex-col gap-4 p-4"
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <div className="flex items-baseline justify-between">
        <h2 className="font-semibold text-slate-900">Your documents</h2>
        {documents && documents.length > 0 && <span className="text-xs text-slate-500">{documents.length}</span>}
      </div>

      <input
        ref={addInput}
        type="file"
        multiple
        accept={ACCEPTED_EXTENSIONS.join(',')}
        onChange={onPickFiles}
        className="hidden"
      />
      <input
        ref={versionInput}
        type="file"
        accept={ACCEPTED_EXTENSIONS.join(',')}
        onChange={onPickVersion}
        className="hidden"
      />
      <button
        type="button"
        onClick={() => addInput.current?.click()}
        className={`rounded-xl border-2 border-dashed px-4 py-5 text-center transition ${
          dragging ? 'border-emerald-500 bg-emerald-50' : 'border-slate-300 hover:border-emerald-400 hover:bg-slate-50'
        }`}
      >
        <span className="block text-sm font-medium text-slate-800">
          Drop files here or <span className="text-emerald-700 underline">browse</span>
        </span>
        <span className="mt-1 block text-xs text-slate-500">PDF, Word (.docx), text, Markdown or CSV · up to 20 MB</span>
      </button>

      {activeJobs.map((job) => (
        <div key={job.id} className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-sm">
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0 truncate font-medium text-slate-900" title={job.file.name}>
              {job.replace ? `New version of ${job.replace.name}` : job.file.name}
            </p>
            <button
              type="button"
              onClick={() => cancel(job)}
              className="shrink-0 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              Cancel
            </button>
          </div>
          <p className="mt-1 text-xs text-slate-600">{progressText(job)}</p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-emerald-100">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all duration-500"
              style={{ width: `${job.state === 'queued' ? 0 : percent(job.progress)}%` }}
            />
          </div>
        </div>
      ))}

      {finishedJobs.map((job) => (
        <div
          key={job.id}
          role="status"
          className={`flex items-start gap-2 rounded-lg p-3 text-xs leading-relaxed ${
            job.state === 'done'
              ? 'bg-emerald-50 text-emerald-900'
              : job.state === 'failed'
                ? 'bg-rose-50 text-rose-800'
                : 'bg-slate-100 text-slate-700'
          }`}
        >
          <span className="flex-1">{job.message}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setJobs((list) => list.filter((j) => j.id !== job.id))}
            className="shrink-0 px-1 text-base leading-none opacity-60 hover:opacity-100"
          >
            ×
          </button>
        </div>
      ))}

      {loadError && (
        <p className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">
          {loadError}{' '}
          <button type="button" onClick={() => void onChanged()} className="font-medium underline">
            Retry
          </button>
        </p>
      )}

      {documents === null && !loadError && (
        <div className="space-y-2" aria-label="Loading documents">
          {[0, 1].map((i) => (
            <div key={i} className="h-16 animate-pulse rounded-lg bg-slate-100" />
          ))}
        </div>
      )}

      {documents && documents.length === 0 && activeJobs.length === 0 && (
        <p className="text-sm leading-relaxed text-slate-500">
          No documents yet. The text is extracted in your browser; the file itself is never uploaded or stored.
        </p>
      )}

      {documents && documents.length > 0 && (
        <ul className="space-y-2">
          {documents.map((doc) => {
            const current = doc.current;
            const ours = uploadingInto.has(doc.id);
            if (!current && ours) return null; // a brand-new document still uploading: shown above
            const unit = current?.locatorKind === 'section' ? 'section' : 'page';
            return (
              <li key={doc.id} className="rounded-lg border border-slate-200 bg-white p-3">
                <p className="truncate text-sm font-medium text-slate-900" title={doc.name}>
                  {doc.name}
                </p>
                {current ? (
                  <p
                    className="mt-0.5 text-xs text-slate-500"
                    title={`Live since ${new Date(current.readyAt).toLocaleString()}`}
                  >
                    v{current.version} · {plural(current.pageCount, unit)} · {plural(current.chunkCount, 'passage')}
                  </p>
                ) : (
                  <p className="mt-0.5 text-xs text-slate-500">Not live yet</p>
                )}
                <div className="mt-1.5 flex flex-wrap gap-1.5 empty:hidden">
                  {current && current.flaggedChunks > 0 && (
                    <span
                      className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800"
                      title="These passages contain text that looks like instructions to an AI. They are treated as content and never followed."
                    >
                      {plural(current.flaggedChunks, 'flagged passage')}
                    </span>
                  )}
                  {current && current.emptyPages > 0 && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                      {plural(current.emptyPages, unit)} without text
                    </span>
                  )}
                  {current && !current.searchable && (
                    <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-medium text-rose-800">
                      Indexed with an older model: upload it again
                    </span>
                  )}
                  {ours && current && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800">
                      New version uploading
                    </span>
                  )}
                  {doc.upload && !ours && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                      Unfinished upload of v{doc.upload.version} ({doc.upload.pagesIndexed}/{doc.upload.pageCount}){' '}
                      <button type="button" onClick={() => void discard(doc)} className="font-medium underline">
                        discard
                      </button>
                    </span>
                  )}
                </div>
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                  {current?.searchable && (
                    <button
                      type="button"
                      onClick={() => onOpenSession(doc)}
                      className="font-medium text-slate-700 hover:underline"
                    >
                      Chat about this
                    </button>
                  )}
                  {current && (
                    <button
                      type="button"
                      onClick={() => pickNewVersion(doc)}
                      disabled={ours}
                      className="font-medium text-emerald-700 hover:underline disabled:opacity-40"
                    >
                      Upload new version
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void remove(doc)}
                    disabled={deleting === doc.id}
                    className="font-medium text-rose-700 hover:underline disabled:opacity-40"
                  >
                    {deleting === doc.id ? 'Deleting…' : 'Delete'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
        This demo uses Google’s free Gemini tier, which may use submitted text to improve Google’s products. Please
        don’t upload confidential documents.
      </p>
    </div>
  );
}
