import { GitHubClient } from '../../github/application/githubClient';
import { ReviewHistoryEntry } from '../../github/domain/reviewHistory';
import { Logger } from '../../../shared/types/logger';

/**
 * Total character budget for the review-history section (prior feedback plus
 * current code evidence pinned to the head SHA). Kept in sync with
 * `promptBuilder`'s default history allowance: min(9000, 0.3 * maxPromptChars)
 * = 5400 chars for the default 18000-char prompt.
 */
export const MAX_CONTEXT_CHARS = 5400;
export const MAX_FILE_CHARS = 700;
export const MAX_FILES = 3;
export const CODE_WINDOW_LINES = 40;
export const CODE_LINES_BEFORE_ANCHOR = 8;
export const MAX_ENTRY_BODY_CHARS = 1200;

const NOISE_BODY = /^(?:\/(?:lgtm|approve|retest|hold|dismiss)\b[.!\s]*|(\+1|-1)|(?:👍|👎|🎉))$/i;

export interface HistoryReply {
  reference: string;
  author: string;
  body: string;
  updatedAt: string;
}

export interface HistoryItem {
  /** Stable identity, e.g. `inline:1234`. */
  reference: string;
  kind: 'inline' | 'review' | 'conversation';
  author: string;
  body: string;
  updatedAt: string;
  path?: string;
  line?: number | null;
  outdated?: boolean;
  state?: string;
  /** Review body that created this inline thread, when known. */
  reviewReference?: string | null;
  replies: HistoryReply[];
}

export function referenceOf(entry: Pick<ReviewHistoryEntry, 'kind' | 'id'>): string {
  return `${entry.kind}:${entry.id}`;
}

export function normalizeBody(body: string): string {
  return (body ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isNoiseBody(body: string): boolean {
  const normalized = normalizeBody(body);
  return normalized.length < 3 || NOISE_BODY.test(normalized);
}

function truncateBody(body: string): string {
  const normalized = normalizeBody(body);
  return normalized.length > MAX_ENTRY_BODY_CHARS
    ? `${normalized.slice(0, MAX_ENTRY_BODY_CHARS)}…`
    : normalized;
}

/**
 * Groups flat GitHub history into stable threads: inline conversations keep
 * their replies, reviews keep their state, and inline threads are linked back
 * to the review body that produced them. Every participant is kept — the AI's
 * own feedback is never the exclusive source.
 */
export function buildHistoryThreads(entries: ReviewHistoryEntry[]): HistoryItem[] {
  const deduped = new Map<string, ReviewHistoryEntry>();
  for (const entry of entries) deduped.set(referenceOf(entry), entry);

  const reviewRefs = new Map<number, string>();
  for (const entry of deduped.values()) {
    if (entry.kind === 'review') reviewRefs.set(entry.id, referenceOf(entry));
  }

  const items = new Map<string, HistoryItem>();
  const replies: ReviewHistoryEntry[] = [];

  for (const entry of deduped.values()) {
    if (entry.kind === 'inline' && entry.replyToId && entry.replyToId !== entry.id) {
      replies.push(entry);
      continue;
    }
    if (isNoiseBody(entry.body)) continue;
    items.set(referenceOf(entry), {
      reference: referenceOf(entry),
      kind: entry.kind,
      author: entry.author,
      body: truncateBody(entry.body),
      updatedAt: entry.updatedAt ?? '',
      ...(entry.path ? { path: entry.path } : {}),
      ...(entry.line !== undefined ? { line: entry.line } : {}),
      ...(entry.kind === 'inline' ? { outdated: Boolean(entry.outdated) } : {}),
      ...(entry.state ? { state: entry.state } : {}),
      reviewReference:
        entry.kind === 'inline' && entry.reviewId ? reviewRefs.get(entry.reviewId) ?? null : null,
      replies: [],
    });
  }

  for (const reply of replies) {
    if (isNoiseBody(reply.body)) continue;
    const rendered: HistoryReply = {
      reference: referenceOf(reply),
      author: reply.author,
      body: truncateBody(reply.body),
      updatedAt: reply.updatedAt ?? '',
    };
    const root = items.get(`inline:${reply.replyToId}`);
    if (root) {
      root.replies.push(rendered);
      continue;
    }
    // Orphan reply (root filtered out or unavailable): promote it so no
    // feedback is silently dropped.
    items.set(referenceOf(reply), {
      reference: referenceOf(reply),
      kind: 'inline',
      author: reply.author,
      body: rendered.body,
      updatedAt: rendered.updatedAt,
      ...(reply.path ? { path: reply.path } : {}),
      ...(reply.line !== undefined ? { line: reply.line } : {}),
      outdated: Boolean(reply.outdated),
      reviewReference: null,
      replies: [],
    });
  }

  for (const item of items.values()) {
    item.replies.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  }

  return [...items.values()];
}

/**
 * Ranks feedback so the most decision-relevant context survives truncation:
 * feedback on code we can actually see now, then discussions (decisions and
 * author explanations), then comments whose anchor moved, then the AI's own
 * prior findings. Recency breaks ties.
 */
export function prioritizeHistory(
  items: HistoryItem[],
  changedPaths: string[],
  botLogin: string
): HistoryItem[] {
  const changed = new Set(changedPaths);
  const weight = (item: HistoryItem): number => {
    let score = 0;
    if (item.path && changed.has(item.path)) score += 8;
    if (item.replies.length > 0) score += 4;
    if (item.outdated) score += 2;
    if (botLogin && item.author === botLogin) score += 1;
    return score;
  };

  return [...items].sort(
    (a, b) =>
      weight(b) - weight(a) ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.reference.localeCompare(b.reference)
  );
}

export function renderHistoryItem(item: HistoryItem): string {
  const location = item.path ? ` ${item.path}${item.line ? `:${item.line}` : ''}` : '';
  const flags: string[] = [];
  if (item.kind === 'inline') flags.push(`outdated=${item.outdated ? 'yes' : 'no'}`);
  if (item.state) flags.push(`state=${item.state}`);
  if (item.updatedAt) flags.push(`updated=${item.updatedAt}`);
  if (item.reviewReference) flags.push(`review=${item.reviewReference}`);

  const lines = [
    `[${item.reference}]${location}${flags.length > 0 ? ` (${flags.join(', ')})` : ''}`,
    `  ${item.author}: ${item.body}`,
  ];
  for (const reply of item.replies) {
    lines.push(`  reply ${reply.author} (${reply.updatedAt}): ${reply.body}`);
  }
  return lines.join('\n');
}

/**
 * Extracts a line-numbered window around the commented line so the AI can
 * judge whether feedback was really addressed, instead of only seeing the head
 * of a long file.
 */
export function extractCodeWindow(
  content: string,
  line?: number | null,
  options: { maxLines?: number; maxChars?: number; linesBeforeAnchor?: number } = {}
): { text: string; start: number; end: number; truncated: boolean } {
  if (!content) return { text: '', start: 0, end: 0, truncated: false };

  const maxLines = options.maxLines ?? CODE_WINDOW_LINES;
  const maxChars = options.maxChars ?? MAX_FILE_CHARS;
  const linesBefore = options.linesBeforeAnchor ?? CODE_LINES_BEFORE_ANCHOR;
  const fileLines = content.split('\n');

  const hasAnchor = typeof line === 'number' && line > 0;
  const anchor = hasAnchor ? Math.min(line as number, fileLines.length) : 1;
  const start = Math.max(1, hasAnchor ? anchor - linesBefore : 1);
  const end = Math.min(fileLines.length, start + maxLines - 1);

  const rendered: string[] = [];
  if (start > 1) rendered.push(`[L1-${start - 1} omitted]`);

  let used = 0;
  let lastRendered = start - 1;
  for (let n = start; n <= end; n++) {
    const row = `[L${n}] ${fileLines[n - 1]}`;
    if (used + row.length + 1 > maxChars) break;
    rendered.push(row);
    used += row.length + 1;
    lastRendered = n;
  }
  if (lastRendered < fileLines.length) rendered.push(`[L${lastRendered + 1}-${fileLines.length} omitted]`);

  return {
    text: rendered.join('\n'),
    start,
    end: lastRendered,
    truncated: start > 1 || lastRendered < fileLines.length,
  };
}

export function renderCodeEvidence(
  path: string,
  line: number | null | undefined,
  headSha: string,
  content: string | null
): string {
  if (content === null) {
    return `\nCurrent file ${JSON.stringify(path)} at ${headSha}: [Unavailable or deleted]\n`;
  }
  const window = extractCodeWindow(content, line ?? null);
  const anchorLabel = line ? ` around L${line}` : ' (head of file)';
  return `\nCurrent file ${JSON.stringify(path)} at ${headSha}${anchorLabel}:\n${window.text}\n`;
}

export async function buildReviewContext(
  github: GitHubClient,
  owner: string,
  repo: string,
  prNumber: number,
  headSha: string,
  changedPaths: string[],
  logger?: Logger
): Promise<string> {
  let history: ReviewHistoryEntry[] = [];
  let botLogin = '';

  try {
    const [entries, user] = await Promise.all([
      github.getReviewHistory(owner, repo, prNumber),
      github.getAuthenticatedUser().catch(() => ({ login: '' })),
    ]);
    history = entries;
    botLogin = user.login;
  } catch (error: any) {
    // Prior feedback is valuable but not essential: a failed history call must
    // never block reviewing the current changes.
    const reason = error instanceof Error ? error.message : String(error);
    logger?.warn('Failed to fetch prior review history; continuing without it', {
      repository: `${owner}/${repo}`,
      pr_number: prNumber,
      error: reason,
    });
    return `[Prior feedback unavailable: ${reason}]\n`;
  }

  const items = prioritizeHistory(buildHistoryThreads(history), changedPaths, botLogin);
  if (items.length === 0) return '[No prior feedback]\n';

  const fileReserve = MAX_FILES * (MAX_FILE_CHARS + 160);
  const historyBudget = Math.max(0, MAX_CONTEXT_CHARS - fileReserve);

  let context = '';
  const included: HistoryItem[] = [];
  for (const item of items) {
    const block = `${renderHistoryItem(item)}\n`;
    if (context.length + block.length > historyBudget) continue;
    context += block;
    included.push(item);
  }
  if (included.length < items.length) {
    context += '[Some history omitted due to context limits.]\n';
  }

  const paths = [
    ...new Set(included.map((item) => item.path).filter((path): path is string => !!path)),
  ].slice(0, MAX_FILES);

  for (const path of paths) {
    const anchor =
      included.find((item) => item.path === path && typeof item.line === 'number' && item.line > 0)
        ?.line ?? null;
    try {
      const content = await github.getFileAtCommit(owner, repo, path, headSha);
      context += renderCodeEvidence(path, anchor, headSha, content);
    } catch {
      context += `\nCurrent file ${JSON.stringify(path)} at ${headSha}: [Unavailable]\n`;
    }
  }

  return context;
}
