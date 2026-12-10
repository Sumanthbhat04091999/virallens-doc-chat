/**
 * Client for the Express API. Requests go to /api/* on this origin; Next.js rewrites them to the
 * API deployment, so the session cookie stays first-party and no CORS is involved.
 */

export interface User {
  id: string;
  email: string;
}

export interface LiveVersion {
  versionId: string;
  version: number;
  filename: string;
  pageCount: number;
  locatorKind: 'page' | 'section';
  chunkCount: number;
  emptyPages: number;
  flaggedChunks: number;
  sizeBytes: number;
  readyAt: string;
  searchable: boolean;
}

export interface PendingUpload {
  versionId: string;
  version: number;
  filename: string;
  pageCount: number;
  pagesIndexed: number;
  startedAt: string;
}

export interface DocumentSummary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  current: LiveVersion | null;
  upload: PendingUpload | null;
}

export interface Passage {
  documentId: string;
  documentName: string;
  version: number;
  locator: string;
  passage: string;
  flagged: boolean;
}

export interface Citation extends Passage {
  n: number;
  quote: string;
}

/** A place among the passages searched for an answer that holds instruction-like text. */
export interface FlaggedPlace {
  documentId: string;
  documentName: string;
  locator: string;
}

export interface ChatResponse {
  status: 'answered' | 'partial' | 'not_found' | 'no_documents';
  reason?: 'unverified' | 'not_in_documents';
  answer: string;
  missing?: string;
  citations: Citation[];
  closest: Passage[];
  flagged?: FlaggedPlace[];
  notices: string[];
  model?: string;
}

export interface HistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly data: { retryAfterSeconds?: number; daily?: boolean; reason?: string } = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...init,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', ...init.headers },
    });
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.');
  }
  if (response.status === 204) return undefined as T;
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const message =
      typeof data.error === 'string' ? data.error : `The server returned an error (${response.status}).`;
    throw new ApiError(response.status, message, data);
  }
  return data as T;
}

const post = <T>(path: string, body: unknown = {}) => request<T>(path, { method: 'POST', body: JSON.stringify(body) });

export const api = {
  /** The signed-in user, or null. */
  me: () => request<{ user: User | null }>('/auth/me'),
  signup: (email: string, password: string) => post<{ user: User }>('/auth/signup', { email, password }),
  login: (email: string, password: string) => post<{ user: User }>('/auth/login', { email, password }),
  logout: () => post<void>('/auth/logout'),
  deleteAccount: (password: string) => post<void>('/auth/account/delete', { password }),

  listDocuments: () => request<{ documents: DocumentSummary[] }>('/documents'),
  startUpload: (body: {
    filename: string;
    mimeType: string;
    sizeBytes: number;
    pageCount: number;
    locatorKind: 'page' | 'section';
    replaceDocumentId?: string;
  }) => post<{ documentId: string; versionId: string; version: number }>('/documents', body),
  addPages: (versionId: string, pages: { number: number; text: string }[]) =>
    post<{ chunks: number; flagged: number }>(`/documents/versions/${versionId}/pages`, { pages }),
  completeUpload: (versionId: string, emptyPages: number) =>
    post<{ documentId: string; version: number; chunkCount: number; flaggedChunks: number; replacedVersion: number | null }>(
      `/documents/versions/${versionId}/complete`,
      { emptyPages },
    ),
  cancelUpload: (versionId: string) => request<void>(`/documents/versions/${versionId}`, { method: 'DELETE' }),
  deleteDocument: (documentId: string) => request<void>(`/documents/${documentId}`, { method: 'DELETE' }),

  ask: (question: string, history: HistoryTurn[], documentIds?: string[]) =>
    post<ChatResponse>('/chat', { question, history, documentIds }),
};
