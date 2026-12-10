'use client';

import { useId, useState } from 'react';
import type { ChatResponse, Citation, FlaggedPlace, Passage } from '@/lib/api';
import { findQuote } from '@/lib/highlight';

/** documentId -> live version number (null while a document has no live version yet). */
export type LiveVersions = ReadonlyMap<string, number | null>;

const CONTEXT_CHARS = 220;

/**
 * Shows a stored passage with the verified quote highlighted. Everything here is rendered as plain
 * text: React escapes it, and nothing from a document or the model is ever turned into HTML or links.
 */
function PassageText({ passage, quote, expanded }: { passage: string; quote?: string; expanded: boolean }) {
  const range = quote ? findQuote(passage, quote) : null;
  if (!range) {
    const long = passage.length > CONTEXT_CHARS * 2;
    return <span>{expanded || !long ? passage : `${passage.slice(0, CONTEXT_CHARS * 2)}…`}</span>;
  }
  const [start, end] = range;
  const from = expanded ? 0 : Math.max(0, start - CONTEXT_CHARS);
  const to = expanded ? passage.length : Math.min(passage.length, end + CONTEXT_CHARS);
  return (
    <span>
      {from > 0 && '…'}
      {passage.slice(from, start)}
      <mark className="quote">{passage.slice(start, end)}</mark>
      {passage.slice(end, to)}
      {to < passage.length && '…'}
    </span>
  );
}

function SourceCard({
  source,
  live,
  active = false,
  id,
}: {
  source: Citation | Passage;
  live: LiveVersions;
  active?: boolean;
  id?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const citation = 'n' in source ? source : null;
  const liveVersion = live.get(source.documentId);
  const outdated = liveVersion != null && liveVersion > source.version;
  const long = source.passage.length > CONTEXT_CHARS * 2;

  return (
    <div
      id={id}
      className={`scroll-mt-4 rounded-lg border bg-white p-3 text-sm transition ${
        active ? 'border-emerald-400 ring-2 ring-emerald-200' : 'border-slate-200'
      }`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
        {citation && (
          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded bg-emerald-100 px-1 font-semibold text-emerald-800">
            {citation.n}
          </span>
        )}
        <span className="font-medium text-slate-800">{source.documentName}</span>
        <span>
          v{source.version} · {source.locator}
        </span>
        {source.flagged && (
          <span
            className="rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800"
            title="This passage contains text that looks like instructions to an AI. It was read as content only, never followed."
          >
            contains AI-style instructions
          </span>
        )}
      </div>
      {outdated && (
        <p className="mt-2 rounded bg-amber-50 px-2 py-1 text-xs text-amber-800">
          Quoted from v{source.version}. This document has since been replaced by v{liveVersion}, so ask again for an
          up-to-date answer.
        </p>
      )}
      <p className="mt-2 whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-slate-700">
        <PassageText passage={source.passage} quote={citation?.quote} expanded={expanded} />
      </p>
      {long && (
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="mt-1 text-xs font-medium text-emerald-700 hover:underline"
        >
          {expanded ? 'Show less' : 'Show the whole passage'}
        </button>
      )}
    </div>
  );
}

/** The answer text, with [n] markers turned into buttons that jump to source n. */
function AnswerText({ text, count, onCite }: { text: string; count: number; onCite: (n: number) => void }) {
  return (
    <p className="whitespace-pre-wrap leading-relaxed text-slate-900">
      {text.split(/(\[\d+\])/g).map((part, index) => {
        const marker = /^\[(\d+)\]$/.exec(part);
        const n = marker ? Number(marker[1]) : 0;
        if (marker && n >= 1 && n <= count) {
          return (
            <button
              key={index}
              type="button"
              onClick={() => onCite(n)}
              className="mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded bg-emerald-100 px-1 align-text-top text-xs font-semibold text-emerald-800 hover:bg-emerald-200"
              aria-label={`Show source ${n}`}
            >
              {n}
            </button>
          );
        }
        return <span key={index}>{part}</span>;
      })}
    </p>
  );
}

/** Says where instruction-like text was found among the passages searched, so the notice makes sense on its own. */
function flaggedNotice(places: FlaggedPlace[] = []): string[] {
  if (places.length === 0) return [];
  const shown =
    places
      .slice(0, 3)
      .map((place) => `${place.documentName}, ${place.locator}`)
      .join('; ') + (places.length > 3 ? '; and others' : '');
  return [
    places.length === 1
      ? `A passage searched for this answer (${shown}) contains text that looks like instructions to an AI. It was treated as document content and not followed.`
      : `Passages searched for this answer (${shown}) contain text that looks like instructions to an AI. They were treated as document content and not followed.`,
  ];
}

function Notices({ response }: { response: ChatResponse }) {
  const notices = [...flaggedNotice(response.flagged), ...response.notices];
  if (notices.length === 0) return null;
  return (
    <ul className="mt-3 space-y-1">
      {notices.map((notice) => (
        <li key={notice} className="flex gap-2 rounded-lg bg-sky-50 px-3 py-2 text-xs leading-relaxed text-sky-900">
          <span aria-hidden="true">ⓘ</span>
          <span>{notice}</span>
        </li>
      ))}
    </ul>
  );
}

export function AnswerView({ response, live }: { response: ChatResponse; live: LiveVersions }) {
  const [active, setActive] = useState<number | null>(null);
  const uid = useId();
  const sourceId = (n: number) => `${uid}-source-${n}`;

  const cite = (n: number) => {
    setActive(n);
    document.getElementById(sourceId(n))?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  if (response.status === 'no_documents') {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
        You don’t have any documents ready yet. Upload one, then ask again.
      </div>
    );
  }

  if (response.status === 'not_found') {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
        <p className="font-medium text-amber-900">Not found in your documents</p>
        <p className="mt-1 text-sm leading-relaxed text-amber-800">
          {response.reason === 'unverified'
            ? 'A draft answer was written, but its quotes could not be matched to your documents word for word, so it is not shown.'
            : 'Your documents don’t seem to answer this. Try rephrasing, or upload the document that covers it.'}
        </p>
        {response.closest.length > 0 && (
          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-medium text-amber-900">
              Closest passages that were checked ({response.closest.length})
            </summary>
            <div className="mt-2 space-y-2">
              {response.closest.map((passage, index) => (
                <SourceCard key={index} source={passage} live={live} />
              ))}
            </div>
          </details>
        )}
        <Notices response={response} />
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <AnswerText text={response.answer} count={response.citations.length} onCite={cite} />
      {response.status === 'partial' && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm leading-relaxed text-amber-800">
          <span className="font-medium">Only partly answered.</span>{' '}
          {response.missing
            ? `Not covered by your documents: ${response.missing}`
            : 'Part of the question isn’t covered by your documents.'}
        </p>
      )}
      <Notices response={response} />
      <div className="mt-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Sources · each quote checked word for word
        </p>
        <div className="mt-2 space-y-2">
          {response.citations.map((citation) => (
            <SourceCard
              key={citation.n}
              id={sourceId(citation.n)}
              source={citation}
              live={live}
              active={active === citation.n}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
