import { FeedbackAssessment, ReviewIssue } from '../../ai/application/aiTypes';
import { normalizeFilePath } from './diffLineValidator';

/**
 * Minimum share of shared significant words for two findings to be treated as
 * the same issue. Deliberately conservative: it errs towards reporting a new
 * inline comment rather than hiding a genuinely new finding.
 */
const DUPLICATE_SIMILARITY_THRESHOLD = 0.4;

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'is', 'are', 'for', 'on', 'with',
  'this', 'that', 'it', 'be', 'as', 'at', 'by', 'from', 'should', 'would', 'could',
  'please', 'use', 'using', 'we', 'you', 'not', 'can', 'may', 'when', 'then', 'here',
]);

export function tokenize(text: string): Set<string> {
  const tokens = (text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s_]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 2 && !STOP_WORDS.has(token));
  return new Set(tokens);
}

/** Share of the smaller token set that appears in the other, in the range 0..1. */
export function tokenOverlap(a: string, b: string): number {
  const left = tokenize(a);
  const right = tokenize(b);
  if (left.size === 0 || right.size === 0) return 0;

  let shared = 0;
  for (const token of left) {
    if (right.has(token)) shared++;
  }
  return shared / Math.min(left.size, right.size);
}

/**
 * True when a fresh finding restates feedback the AI already classified as
 * `still_open` on the same file (and line, when both sides carry one). Keeps
 * re-reviews from re-posting the same inline comment on every push.
 */
export function isStillOpenDuplicate(
  issue: ReviewIssue,
  assessments: FeedbackAssessment[],
  threshold: number = DUPLICATE_SIMILARITY_THRESHOLD
): boolean {
  if (!issue.file) return false;
  const issuePath = normalizeFilePath(issue.file);

  return assessments.some((assessment) => {
    if (assessment.status !== 'still_open' || !assessment.file) return false;
    if (normalizeFilePath(assessment.file) !== issuePath) return false;
    if (issue.line && assessment.line && issue.line !== assessment.line) return false;

    const evidence = (assessment.note ?? '').trim();
    if (!evidence) return true;
    return tokenOverlap(issue.description, evidence) >= threshold;
  });
}
