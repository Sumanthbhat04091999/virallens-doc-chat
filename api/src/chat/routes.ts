import { Router } from 'express';
import { z } from 'zod';
import { currentUser, requireUser } from '../auth/middleware.js';
import { withUser } from '../db/user-scope.js';
import type { Deps } from '../deps.js';
import { HttpError } from '../http.js';
import { consumeToday } from '../usage.js';
import { ANSWER_SCHEMA, buildPrompt, retrievalQuery, SYSTEM_PROMPT } from './prompt.js';
import { locatorLabel, retrievePassages, type RetrievedPassage } from './retrieve.js';
import { parseModelAnswer, verifyAnswer } from './verify.js';

const PASSAGES_FOR_MODEL = 8;

const ChatBody = z.object({
  question: z.string().trim().min(1, 'Ask a question.').max(2000, 'Keep questions under 2,000 characters.'),
  history: z
    .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(8000) }))
    .max(20)
    .default([]),
  documentIds: z.array(z.uuid()).max(200).optional(),
});

export type ChatStatus = 'answered' | 'partial' | 'not_found' | 'no_documents';

const passageView = (passage: RetrievedPassage) => ({
  documentId: passage.documentId,
  documentName: passage.documentName,
  version: passage.version,
  locator: locatorLabel(passage.locatorKind, passage.page),
  passage: passage.content,
  flagged: passage.flagged,
});

/** Says where instruction-like text was found among the passages searched, so the notice makes sense on its own. */
function flaggedNotices(passages: RetrievedPassage[]): string[] {
  const places = [
    ...new Set(
      passages.filter((p) => p.flagged).map((p) => `${p.documentName}, ${locatorLabel(p.locatorKind, p.page)}`),
    ),
  ];
  if (places.length === 0) return [];
  const shown = places.slice(0, 3).join('; ') + (places.length > 3 ? '; and others' : '');
  return [
    places.length === 1
      ? `A passage searched for this answer (${shown}) contains text that looks like instructions to an AI. It was treated as document content and not followed.`
      : `Passages searched for this answer (${shown}) contain text that looks like instructions to an AI. They were treated as document content and not followed.`,
  ];
}

export function chatRoutes(deps: Deps): Router {
  const router = Router();
  const { db, ai, config } = deps;
  router.use(requireUser(deps));

  router.post('/', async (req, res) => {
    const body = ChatBody.parse(req.body);
    const user = currentUser(res);

    const liveVersions = await withUser(db, user.id, async (q) => {
      const { rows } = await q.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM document_versions WHERE status = 'ready' AND embedding_model = $1",
        [ai.embeddingModel],
      );
      const count = rows[0]?.n ?? 0;
      if (count > 0 && !(await consumeToday(q, user.id, 'questions', 1, config.limits.questionsPerDay))) {
        throw new HttpError(429, "You've reached today's question limit for this demo. Please try again tomorrow.", {
          daily: true,
        });
      }
      return count;
    });
    if (liveVersions === 0) {
      res.json({ status: 'no_documents', answer: '', citations: [], closest: [], notices: [] });
      return;
    }

    const searchText = retrievalQuery(body.question, body.history);
    const queryEmbedding = await ai.embedQuery(searchText);
    const passages = await withUser(db, user.id, (q) =>
      retrievePassages(q, {
        userId: user.id,
        embeddingModel: ai.embeddingModel,
        queryEmbedding,
        queryText: searchText,
        documentIds: body.documentIds,
        limit: PASSAGES_FOR_MODEL,
      }),
    );

    const notices = flaggedNotices(passages);
    if (passages.length === 0) {
      res.json({ status: 'not_found', answer: '', citations: [], closest: [], notices });
      return;
    }

    const { json, model } = await ai.generateJson({
      system: SYSTEM_PROMPT,
      prompt: buildPrompt(body.question, passages, body.history),
      schema: ANSWER_SCHEMA,
    });
    const parsed = parseModelAnswer(json);
    const verified = parsed
      ? verifyAnswer(parsed, passages)
      : { status: 'not_found' as const, answer: '', citations: [], dropped: 0, missing: undefined, uncheckedNumbers: [] };

    if (verified.status === 'not_found') {
      res.json({
        status: 'not_found',
        // Distinguish "the documents don't say" from "an answer was drafted but its sources didn't check out".
        reason: verified.dropped > 0 ? 'unverified' : 'not_in_documents',
        answer: '',
        citations: [],
        closest: passages.slice(0, 3).map(passageView),
        notices,
        model,
      });
      return;
    }

    if (verified.uncheckedNumbers.length > 0) {
      notices.push(
        `These figures are not written in the cited passages (they may be calculated): ${verified.uncheckedNumbers
          .slice(0, 5)
          .join(', ')}. Check them against the sources.`,
      );
    }
    res.json({
      status: verified.status,
      answer: verified.answer,
      missing: verified.missing,
      citations: verified.citations.map((citation) => ({
        n: citation.n,
        quote: citation.quote,
        ...passageView(passages[citation.passageIndex]!),
      })),
      closest: [],
      notices,
      model,
    });
  });

  return router;
}
