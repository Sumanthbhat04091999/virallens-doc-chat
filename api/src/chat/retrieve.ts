import type { Queryable } from '../db/db.js';

export interface RetrievedPassage {
  id: string;
  documentId: string;
  documentName: string;
  version: number;
  locatorKind: 'page' | 'section';
  page: number;
  content: string;
  flagged: boolean;
  /** Cosine similarity to the question (null if it was only found by keyword search). */
  similarity: number | null;
  score: number;
}

interface Row {
  id: string;
  document_id: string;
  document_name: string;
  version: number;
  locator_kind: 'page' | 'section';
  page: number;
  content: string;
  flagged: boolean;
  similarity?: number;
}

const CANDIDATES = 24;
const RRF_K = 60;

const SELECT = `c.id::text AS id, c.document_id, d.name AS document_name, v.version, v.locator_kind,
                c.page, c.content, c.flagged`;
const JOINS = `JOIN document_versions v ON v.id = c.version_id AND v.status = 'ready' AND v.embedding_model = $2
               JOIN documents d ON d.id = c.document_id`;
const SCOPE = `($3::uuid[] IS NULL OR c.document_id = ANY($3::uuid[]))`;

/**
 * Hybrid search over the user's live passages: vector similarity (meaning) plus Postgres
 * full-text search (exact terms such as names, codes and numbers in tables), merged with
 * reciprocal rank fusion. Must run inside withUser(), so row-level security limits it to the
 * user's own rows; the explicit user filter below is belt and braces.
 *
 * The vector search is exact (no ANN index): one user's library is small enough, and exact
 * search never silently drops the right passage the way a filtered approximate index can.
 */
export async function retrievePassages(
  q: Queryable,
  args: {
    userId: string;
    embeddingModel: string;
    queryEmbedding: number[];
    queryText: string;
    documentIds?: string[];
    limit: number;
  },
): Promise<RetrievedPassage[]> {
  const scope = args.documentIds?.length ? args.documentIds : null;
  const vectorLiteral = `[${args.queryEmbedding.join(',')}]`;

  const semantic = await q.query<Row>(
    `SELECT ${SELECT}, (1 - (c.embedding <=> $1::vector))::float8 AS similarity
       FROM chunks c ${JOINS}
      WHERE c.user_id = $4 AND ${SCOPE}
      ORDER BY c.embedding <=> $1::vector
      LIMIT ${CANDIDATES}`,
    [vectorLiteral, args.embeddingModel, scope, args.userId],
  );

  // OR together the question's stemmed terms; ts_rank_cd favours passages that match more of them.
  const keyword = await q.query<Row>(
    `WITH query AS (
       SELECT string_agg(quote_literal(lexeme), ' | ')::tsquery AS tsq
         FROM unnest(tsvector_to_array(to_tsvector('english', $1))) AS lexeme
        WHERE position(E'\\\\' IN lexeme) = 0
     )
     SELECT ${SELECT}
       FROM query, chunks c ${JOINS}
      WHERE query.tsq IS NOT NULL AND c.tsv @@ query.tsq AND c.user_id = $4 AND ${SCOPE}
      ORDER BY ts_rank_cd(c.tsv, query.tsq) DESC
      LIMIT ${CANDIDATES}`,
    [args.queryText, args.embeddingModel, scope, args.userId],
  );

  const merged = new Map<string, RetrievedPassage>();
  const add = (rows: Row[]) =>
    rows.forEach((row, rank) => {
      const existing = merged.get(row.id);
      const contribution = 1 / (RRF_K + rank + 1);
      if (existing) {
        existing.score += contribution;
        if (row.similarity !== undefined) existing.similarity = row.similarity;
        return;
      }
      merged.set(row.id, {
        id: row.id,
        documentId: row.document_id,
        documentName: row.document_name,
        version: row.version,
        locatorKind: row.locator_kind,
        page: row.page,
        content: row.content,
        flagged: row.flagged,
        similarity: row.similarity ?? null,
        score: contribution,
      });
    });
  add(semantic.rows);
  add(keyword.rows);

  return [...merged.values()].sort((a, b) => b.score - a.score).slice(0, args.limit);
}

export function locatorLabel(kind: 'page' | 'section', page: number): string {
  return kind === 'page' ? `page ${page}` : `section ${page}`;
}
