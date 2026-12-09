export type ReviewDecision = 'APPROVE' | 'REQUEST_CHANGES';
export type IssueSeverity = 'critical' | 'major' | 'minor';

export interface AIReviewComment {
  file: string;
  line: number;
  text: string;
}

export interface ReviewIssue {
  severity: IssueSeverity;
  file: string;
  line?: number;
  description: string;
  suggestion?: string;
}

export type FeedbackStatus = 'addressed' | 'still_open' | 'cannot_verify';

/**
 * The AI's verdict on a single item of prior feedback.
 * `addressed` requires the current code to demonstrate the fix, `still_open`
 * requires the current code to demonstrate the problem persists, and
 * `cannot_verify` is the default when evidence is insufficient. GitHub's
 * thread state (resolved/outdated) is never treated as proof of correctness.
 */
export interface FeedbackAssessment {
  /** Stable reference of the assessed feedback, e.g. `inline:1234`. */
  reference: string;
  status: FeedbackStatus;
  author?: string;
  file?: string;
  line?: number;
  note?: string;
}

export interface AIReviewResult {
  score: number;
  summary: string;
  verdict: ReviewDecision;
  strengths: string[];
  issues: ReviewIssue[];
  security: string | null;
  performance: string | null;
  comments: AIReviewComment[];
  overallComment: string;
  previousFeedback?: FeedbackAssessment[];
  provider?: string;
}

export interface PRDetails {
  repository: string;
  prNumber: number;
  title: string;
  body: string | null;
  author: string;
  baseBranch: string;
  headBranch: string;
  lastReviewedSha?: string;
  reviewContext?: string;
}

export interface DiffContent {
  files: Array<{
    filename: string;
    patch: string | null;
    status: 'added' | 'modified' | 'deleted' | 'renamed';
  }>;
}
