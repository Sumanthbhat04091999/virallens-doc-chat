import { Router } from 'express';
import { z } from 'zod';
import { currentUser, requireUser } from '../auth/middleware.js';
import type { Queryable } from '../db/db.js';
import { withUser } from '../db/user-scope.js';
import type { Deps } from '../deps.js';
import { HttpError, notFound } from '../http.js';
import { consumeToday, remainingToday } from '../usage.js';
import { chunkPages } from './chunker.js';
import { looksLikeInjection } from './injection.js';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_DOCUMENTS_PER_USER = 200;
/** Unfinished uploads older than this are treated as abandoned and removed. */
const STALE_UPLOAD_HOURS = 6;

const StartBody = z.object({
  filename: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(200),
  sizeBytes: z.number().int().positive().max(MAX_FILE_BYTES, 'Files can be at most 20 MB.'),
  pageCount: z.number().int().positive().max(10_000),
  locatorKind: z.enum(['page', 'section']),
  /** Upload as the next version of this document instead of creating a new one. */
  replaceDocumentId: z.uuid().optional(),
});

const PagesBody = z.object({
  pages: z
    .array(z.object({ number: z.number().int().positive().max(10_000), text: z.string().max(300_000) }))
    .min(1)
    .max(100),
});

const CompleteBody = z.object({ emptyPages: z.number().int().min(0).max(10_000).default(0) });
const VersionParams = z.object({ versionId: z.uuid() });
const DocumentParams = z.object({ documentId: z.uuid() });

interface VersionRow {
  id: string;
  document_id: string;
  version: number;
  filename: string;
  page_count: number;
  status: 'uploading' | 'ready';
}

const toVectorLiteral = (values: number[]) => `[${values.map((v) => Number(v.toPrecision(7))).join(',')}]`;

async function deleteIfEmpty(q: Queryable, documentId: string): Promise<void> {
  await q.query(
    'DELETE FROM documents d WHERE d.id = $1 AND NOT EXISTS (SELECT 1 FROM document_versions v WHERE v.document_id = d.id)',
    [documentId],
  );
}

export function documentRoutes(deps: Deps): Router {
  const router = Router();
  const { db, ai, config } = deps;
  router.use(requireUser(deps));

  /** Lists the user's documents with their live version and any upload in progress. */
  router.get('/', async (_req, res) => {
    const user = currentUser(res);
    const rows = await withUser(db, user.id, async (q) => {
      await q.query(
        `DELETE FROM document_versions WHERE status = 'uploading' AND created_at < now() - make_interval(hours => $1)`,
        [STALE_UPLOAD_HOURS],
      );
      await q.query(
        'DELETE FROM documents d WHERE NOT EXISTS (SELECT 1 FROM document_versions v WHERE v.document_id = d.id)',
      );
      const result = await q.query<Record<string, unknown>>(
        `SELECT d.id, d.name, d.created_at, d.updated_at,
                r.id AS ready_id, r.version AS ready_version, r.filename AS ready_filename,
                r.page_count AS ready_page_count, r.locator_kind AS ready_locator_kind,
                r.chunk_count AS ready_chunk_count, r.empty_pages AS ready_empty_pages,
                r.flagged_chunks AS ready_flagged_chunks, r.size_bytes::float8 AS ready_size_bytes,
                r.ready_at, r.embedding_model AS ready_embedding_model,
                u.id AS upload_id, u.version AS upload_version, u.filename AS upload_filename,
                u.page_count AS upload_page_count, u.created_at AS upload_started_at,
                (SELECT count(DISTINCT c.page)::int FROM chunks c WHERE c.version_id = u.id) AS upload_pages_indexed
           FROM documents d
           LEFT JOIN document_versions r ON r.document_id = d.id AND r.status = 'ready'
           LEFT JOIN document_versions u ON u.document_id = d.id AND u.status = 'uploading'
          ORDER BY d.updated_at DESC`,
      );
      return result.rows;
    });

    res.json({
      documents: rows.map((row) => ({
        id: row.id,
        name: row.name,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        current: row.ready_id
          ? {
              versionId: row.ready_id,
              version: row.ready_version,
              filename: row.ready_filename,
              pageCount: row.ready_page_count,
              locatorKind: row.ready_locator_kind,
              chunkCount: row.ready_chunk_count,
              emptyPages: row.ready_empty_pages,
              flaggedChunks: row.ready_flagged_chunks,
              sizeBytes: row.ready_size_bytes,
              readyAt: row.ready_at,
              // Passages embedded with another model can't be compared with today's queries.
              searchable: row.ready_embedding_model === ai.embeddingModel,
            }
          : null,
        upload: row.upload_id
          ? {
              versionId: row.upload_id,
              version: row.upload_version,
              filename: row.upload_filename,
              pageCount: row.upload_page_count,
              pagesIndexed: row.upload_pages_indexed,
              startedAt: row.upload_started_at,
            }
          : null,
      })),
    });
  });

  /** Starts an upload: creates the document (or the next version of one) in "uploading" state. */
  router.post('/', async (req, res) => {
    const body = StartBody.parse(req.body);
    const user = currentUser(res);
    const created = await withUser(db, user.id, async (q) => {
      let documentId: string;
      if (body.replaceDocumentId) {
        const existing = await q.query<{ id: string }>('SELECT id FROM documents WHERE id = $1', [
          body.replaceDocumentId,
        ]);
        if (!existing.rows[0]) throw notFound('The document you are replacing no longer exists.');
        documentId = existing.rows[0].id;
        // One upload per document at a time: a new upload supersedes an unfinished one.
        await q.query("DELETE FROM document_versions WHERE document_id = $1 AND status = 'uploading'", [documentId]);
      } else {
        const count = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM documents');
        if ((count.rows[0]?.n ?? 0) >= MAX_DOCUMENTS_PER_USER) {
          throw new HttpError(413, `You can keep up to ${MAX_DOCUMENTS_PER_USER} documents. Delete one first.`);
        }
        const inserted = await q.query<{ id: string }>(
          'INSERT INTO documents (user_id, name) VALUES ($1, $2) RETURNING id',
          [user.id, body.filename],
        );
        documentId = inserted.rows[0]!.id;
      }
      const version = await q.query<{ id: string; version: number }>(
        `INSERT INTO document_versions
           (document_id, user_id, version, filename, mime_type, size_bytes, page_count, locator_kind, status, embedding_model)
         SELECT $1, $2, coalesce(max(version), 0) + 1, $3, $4, $5, $6, $7, 'uploading', $8
           FROM document_versions WHERE document_id = $1
         RETURNING id, version`,
        [
          documentId,
          user.id,
          body.filename,
          body.mimeType,
          body.sizeBytes,
          body.pageCount,
          body.locatorKind,
          ai.embeddingModel,
        ],
      );
      return { documentId, versionId: version.rows[0]!.id, version: version.rows[0]!.version };
    });
    res.status(201).json(created);
  });

  /** Adds a batch of extracted pages to an upload: chunk, embed, store. Safe to retry. */
  router.post('/versions/:versionId/pages', async (req, res) => {
    const { versionId } = VersionParams.parse(req.params);
    const { pages } = PagesBody.parse(req.body);
    const user = currentUser(res);
    const pageNumbers = [...new Set(pages.map((p) => p.number))];

    const drafts = chunkPages(pages);
    const { version } = await withUser(db, user.id, async (q) => {
      const found = await q.query<VersionRow>(
        'SELECT id, document_id, version, filename, page_count, status FROM document_versions WHERE id = $1',
        [versionId],
      );
      const row = found.rows[0];
      if (!row) throw notFound('This upload no longer exists. It may have been cancelled or replaced.');
      if (row.status !== 'uploading') throw new HttpError(409, 'This upload has already finished.');
      if (pageNumbers.some((n) => n > row.page_count)) throw new HttpError(400, 'Page number out of range.');

      const counts = await q.query<{ in_document: number; total: number }>(
        `SELECT (SELECT count(*)::int FROM chunks WHERE version_id = $1 AND NOT (page = ANY($2::int[]))) AS in_document,
                (SELECT count(*)::int FROM chunks) AS total`,
        [versionId, pageNumbers],
      );
      const { in_document = 0, total = 0 } = counts.rows[0] ?? {};
      if (in_document + drafts.length > config.limits.maxChunksPerDocument) {
        throw new HttpError(
          413,
          `This document is too long for this demo (over ${config.limits.maxChunksPerDocument} passages). Try splitting it.`,
        );
      }
      if (total + drafts.length > config.limits.maxChunksPerUser) {
        throw new HttpError(413, 'Your library is full for this demo. Delete a document to make room.');
      }
      if ((await remainingToday(q, 'embedded_chunks', config.limits.chunksPerDay)) < drafts.length) {
        throw new HttpError(429, "You've reached today's upload limit for this demo. Please try again tomorrow.", {
          daily: true,
        });
      }
      return { version: row };
    });

    // Embed outside any transaction: never hold a database connection open during an AI call.
    const embeddings = drafts.length
      ? await ai.embedDocuments(drafts.map((d) => ({ title: version.filename, text: d.content })))
      : [];
    const flags = drafts.map((d) => looksLikeInjection(d.content));

    await withUser(db, user.id, async (q) => {
      const current = await q.query<{ status: string }>(
        'SELECT status FROM document_versions WHERE id = $1 FOR UPDATE',
        [versionId],
      );
      if (current.rows[0]?.status !== 'uploading') {
        throw new HttpError(409, 'This upload was cancelled or replaced while it was processing.');
      }
      if (!(await consumeToday(q, user.id, 'embedded_chunks', drafts.length, config.limits.chunksPerDay))) {
        throw new HttpError(429, "You've reached today's upload limit for this demo. Please try again tomorrow.", {
          daily: true,
        });
      }
      await q.query('DELETE FROM chunks WHERE version_id = $1 AND page = ANY($2::int[])', [versionId, pageNumbers]);
      if (drafts.length > 0) {
        await q.query(
          `INSERT INTO chunks (version_id, document_id, user_id, page, seq, content, flagged, embedding)
           SELECT $1, $2, $3, t.page, t.seq, t.content, t.flagged, t.embedding::vector
             FROM unnest($4::int[], $5::int[], $6::text[], $7::boolean[], $8::text[])
                  AS t(page, seq, content, flagged, embedding)`,
          [
            versionId,
            version.document_id,
            user.id,
            drafts.map((d) => d.page),
            drafts.map((d) => d.seq),
            drafts.map((d) => d.content),
            flags,
            embeddings.map(toVectorLiteral),
          ],
        );
      }
    });

    res.json({ chunks: drafts.length, flagged: flags.filter(Boolean).length });
  });

  /**
   * Finishes an upload. In one transaction: the previous live version and all its passages are
   * deleted and this version goes live, so answers never come from an old or half-indexed version.
   */
  router.post('/versions/:versionId/complete', async (req, res) => {
    const { versionId } = VersionParams.parse(req.params);
    const { emptyPages } = CompleteBody.parse(req.body ?? {});
    const user = currentUser(res);

    const outcome = await withUser(db, user.id, async (q) => {
      const found = await q.query<VersionRow & { chunk_count: number; flagged_count: number }>(
        `SELECT v.id, v.document_id, v.version, v.filename, v.page_count, v.status,
                (SELECT count(*)::int FROM chunks c WHERE c.version_id = v.id) AS chunk_count,
                (SELECT count(*)::int FROM chunks c WHERE c.version_id = v.id AND c.flagged) AS flagged_count
           FROM document_versions v WHERE v.id = $1 FOR UPDATE`,
        [versionId],
      );
      const v = found.rows[0];
      if (!v) return { error: notFound('This upload no longer exists. It may have been cancelled or replaced.') };
      if (v.status !== 'uploading') return { error: new HttpError(409, 'This upload has already finished.') };

      if (v.chunk_count === 0) {
        await q.query('DELETE FROM document_versions WHERE id = $1', [v.id]);
        await deleteIfEmpty(q, v.document_id);
        return {
          error: new HttpError(
            422,
            'No readable text was found in this file. If it is a scanned PDF, it needs OCR, which this app does not do yet.',
          ),
        };
      }

      const newer = await q.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM document_versions WHERE document_id = $1 AND status = 'ready' AND version > $2",
        [v.document_id, v.version],
      );
      if ((newer.rows[0]?.n ?? 0) > 0) {
        await q.query('DELETE FROM document_versions WHERE id = $1', [v.id]);
        return { error: new HttpError(409, 'A newer version of this document was uploaded in the meantime.') };
      }

      const replaced = await q.query<{ version: number }>(
        "DELETE FROM document_versions WHERE document_id = $1 AND id <> $2 AND status = 'ready' RETURNING version",
        [v.document_id, v.id],
      );
      await q.query(
        `UPDATE document_versions
            SET status = 'ready', ready_at = now(), chunk_count = $2, flagged_chunks = $3, empty_pages = $4
          WHERE id = $1`,
        [v.id, v.chunk_count, v.flagged_count, Math.min(emptyPages, v.page_count)],
      );
      await q.query('UPDATE documents SET name = $2, updated_at = now() WHERE id = $1', [v.document_id, v.filename]);
      return {
        result: {
          documentId: v.document_id,
          version: v.version,
          chunkCount: v.chunk_count,
          flaggedChunks: v.flagged_count,
          replacedVersion: replaced.rows[0]?.version ?? null,
        },
      };
    });

    if ('error' in outcome) throw outcome.error;
    res.json(outcome.result);
  });

  /** Cancels an unfinished upload and removes everything it stored. */
  router.delete('/versions/:versionId', async (req, res) => {
    const { versionId } = VersionParams.parse(req.params);
    const user = currentUser(res);
    await withUser(db, user.id, async (q) => {
      const removed = await q.query<{ document_id: string }>(
        "DELETE FROM document_versions WHERE id = $1 AND status = 'uploading' RETURNING document_id",
        [versionId],
      );
      if (!removed.rows[0]) throw notFound('Upload not found.');
      await deleteIfEmpty(q, removed.rows[0].document_id);
    });
    res.status(204).end();
  });

  /** Deletes a document: every version, passage and embedding goes with it (ON DELETE CASCADE). */
  router.delete('/:documentId', async (req, res) => {
    const { documentId } = DocumentParams.parse(req.params);
    const user = currentUser(res);
    const removed = await withUser(db, user.id, (q) =>
      q.query('DELETE FROM documents WHERE id = $1 RETURNING id', [documentId]),
    );
    if (!removed.rowCount) throw notFound('Document not found.');
    res.status(204).end();
  });

  return router;
}
