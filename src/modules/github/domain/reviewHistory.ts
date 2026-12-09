export type ReviewHistoryKind = 'review' | 'inline' | 'conversation';

/**
 * A single unit of prior PR feedback (review body, inline review comment or
 * conversation comment). Together with `kind`, `id` forms a review-stable
 * reference (`inline:1234`) that survives force pushes and re-reviews.
 */
export interface ReviewHistoryEntry {
  kind: ReviewHistoryKind;
  id: number;
  author: string;
  body: string;
  updatedAt: string;
  path?: string;
  line?: number | null;
  /** Anchor the comment was originally written against; shifts as the diff moves. */
  originalLine?: number | null;
  /** Root comment id for inline replies; equals `id` for thread roots. */
  replyToId?: number;
  /** Stable thread identity: the root comment id (equals `id` for roots). */
  threadId?: number;
  reviewId?: number | null;
  /** Review state (APPROVED / CHANGES_REQUESTED / COMMENTED / DISMISSED). Context only. */
  state?: string;
  /** Inline comment no longer maps onto the current diff (GitHub dropped its anchor). */
  outdated?: boolean;
}

