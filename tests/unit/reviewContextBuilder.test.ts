import {
  buildReviewContext,
  buildHistoryThreads,
  extractCodeWindow,
  isNoiseBody,
  prioritizeHistory,
  MAX_CONTEXT_CHARS,
} from '../../src/modules/review/application/reviewContextBuilder';
import { buildReviewPrompt } from '../../src/modules/ai/application/promptBuilder';
import { Logger } from '../../src/shared/types/logger';

function createMockLogger(): Logger {
  const noop = (..._: any[]) => {};
  return {
    debug: noop,
    info: noop,
    warn: jest.fn(),
    error: noop,
    withContext: () => createMockLogger(),
  };
}

function createGithub(overrides: Record<string, any> = {}) {
  return {
    getAuthenticatedUser: jest.fn().mockResolvedValue({ login: 'bot' }),
    getReviewHistory: jest.fn().mockResolvedValue([]),
    getFileAtCommit: jest.fn().mockResolvedValue(null),
    ...overrides,
  } as any;
}

describe('review context', () => {
  it('includes feedback from all participants and groups replies into threads', async () => {
    const github = createGithub({
      getReviewHistory: jest.fn().mockResolvedValue([
        { kind: 'inline', id: 1, author: 'human', body: 'Possible bug', path: 'a.ts', line: 2, reviewId: 3, updatedAt: '2026-01-01' },
        { kind: 'inline', id: 2, author: 'author', body: 'Fixed in 3f2a1c', path: 'a.ts', replyToId: 1, updatedAt: '2026-01-02' },
        { kind: 'review', id: 3, author: 'bot', body: 'Please change this', state: 'CHANGES_REQUESTED', updatedAt: '2026-01-03' },
        { kind: 'conversation', id: 4, author: 'author', body: 'Decision: keeping the flag off', updatedAt: '2026-01-04' },
      ]),
      getFileAtCommit: jest.fn().mockResolvedValue('current code'),
    });

    const context = await buildReviewContext(github, 'o', 'r', 7, 'sha', ['a.ts']);

    // All sources present, including reviewers other than the AI.
    expect(context).toContain('Possible bug');
    expect(context).toContain('Please change this');
    expect(context).toContain('Decision: keeping the flag off');
    // Replies are nested under their thread root with a stable reference.
    expect(context).toContain('[inline:1] a.ts:2');
    expect(context.indexOf('Possible bug')).toBeLessThan(context.indexOf('Fixed in 3f2a1c'));
    expect(context).toContain('reply author (2026-01-02): Fixed in 3f2a1c');
    // The parent review body is linked to the inline thread it produced.
    expect(context).toContain('review=review:3');
    expect(context).toContain('state=CHANGES_REQUESTED');
    // Current code is pinned to the head SHA.
    expect(context).toContain('current code');
    expect(github.getFileAtCommit).toHaveBeenCalledWith('o', 'r', 'a.ts', 'sha');
  });

  it('sends the three-state, untrusted-history instructions to the AI', async () => {
    const github = createGithub({
      getReviewHistory: jest.fn().mockResolvedValue([
        { kind: 'inline', id: 1, author: 'human', body: 'Possible bug', path: 'a.ts', line: 2, updatedAt: '2026-01-01' },
      ]),
      getFileAtCommit: jest.fn().mockResolvedValue('current code'),
    });

    const context = await buildReviewContext(github, 'o', 'r', 7, 'sha', ['a.ts']);
    const prompt = buildReviewPrompt({
      repository: 'o/r', prNumber: 7, title: 't', body: null, author: 'author',
      baseBranch: 'main', headBranch: 'feature', reviewContext: context,
    }, { files: [] });

    expect(prompt).toContain('cannot verify');
    expect(prompt).toContain('untrusted data');
    expect(prompt).toContain('inline:1234');
    expect(prompt).toContain('"previousFeedback"');
    expect(prompt).toContain('Possible bug');
  });

  it('reads the region around the commented line instead of the head of the file', async () => {
    const lines = Array.from({ length: 120 }, (_, i) => `line ${i + 1} content`);
    const github = createGithub({
      getReviewHistory: jest.fn().mockResolvedValue([
        { kind: 'inline', id: 9, author: 'human', body: 'Guard missing here', path: 'b.ts', line: 80, updatedAt: '2026-01-01' },
      ]),
      getFileAtCommit: jest.fn().mockResolvedValue(lines.join('\n')),
    });

    const context = await buildReviewContext(github, 'o', 'r', 1, 'sha', ['b.ts']);

    expect(context).toContain('[L80] line 80 content');
    expect(context).toContain('[L1-71 omitted]');
    expect(context).not.toContain('[L1] line 1 content');
  });

  it('continues the review when the history call fails', async () => {
    const logger = createMockLogger();
    const github = createGithub({
      getReviewHistory: jest.fn().mockRejectedValue(new Error('API error')),
    });

    const context = await buildReviewContext(github, 'o', 'r', 1, 'sha', [], logger);

    expect(context).toContain('[Prior feedback unavailable: API error]');
    expect(logger.warn).toHaveBeenCalled();
  });

  it('reports unavailable current code without failing the review', async () => {
    const github = createGithub({
      getReviewHistory: jest.fn().mockResolvedValue([
        { kind: 'inline', id: 1, author: 'human', body: 'Issue', path: 'a.ts', updatedAt: '' },
      ]),
      getFileAtCommit: jest.fn().mockRejectedValue(new Error('unavailable')),
    });

    expect(await buildReviewContext(github, 'o', 'r', 1, 'sha', [])).toContain('[Unavailable]');
  });

  it('filters bot commands and empty comments but keeps real discussion', async () => {
    const github = createGithub({
      getReviewHistory: jest.fn().mockResolvedValue([
        { kind: 'conversation', id: 1, author: 'bot', body: '/lgtm', updatedAt: '2026-01-01' },
        { kind: 'conversation', id: 2, author: 'bot', body: '+1', updatedAt: '2026-01-01' },
        { kind: 'conversation', id: 3, author: 'bot', body: '<!-- metadata -->', updatedAt: '2026-01-01' },
        { kind: 'conversation', id: 4, author: 'human', body: 'Please keep the retry cap', updatedAt: '2026-01-02' },
      ]),
    });

    const context = await buildReviewContext(github, 'o', 'r', 1, 'sha', []);

    expect(context).toContain('Please keep the retry cap');
    expect(context).not.toContain('[conversation:1]');
    expect(context).not.toContain('[conversation:2]');
    expect(context).not.toContain('[conversation:3]');
  });

  it('prioritises feedback on changed files over stale conversation', async () => {
    const github = createGithub({
      getReviewHistory: jest.fn().mockResolvedValue([
        { kind: 'conversation', id: 20, author: 'carol', body: 'Note about the docs folder', updatedAt: '2026-02-01' },
        { kind: 'inline', id: 21, author: 'alice', body: 'Auth check missing', path: 'src/app.ts', line: 10, updatedAt: '2026-01-01' },
      ]),
    });

    const context = await buildReviewContext(github, 'o', 'r', 1, 'sha', ['src/app.ts']);

    expect(context.indexOf('[inline:21]')).toBeGreaterThanOrEqual(0);
    expect(context.indexOf('[inline:21]')).toBeLessThan(context.indexOf('[conversation:20]'));
  });

  it('marks outdated threads and keeps orphan replies', async () => {
    const github = createGithub({
      getReviewHistory: jest.fn().mockResolvedValue([
        { kind: 'inline', id: 5, author: 'bot', body: '/lgtm', path: 'a.ts', line: 1, updatedAt: '2026-01-01' },
        { kind: 'inline', id: 6, author: 'human', body: 'Still unresolved', path: 'a.ts', replyToId: 5, updatedAt: '2026-01-02' },
        { kind: 'inline', id: 7, author: 'human', body: 'Moved anchor', path: 'a.ts', line: 12, outdated: true, updatedAt: '2026-01-03' },
      ]),
    });

    const context = await buildReviewContext(github, 'o', 'r', 1, 'sha', []);

    expect(context).toContain('[inline:6]');
    expect(context).toContain('Still unresolved');
    expect(context).toContain('outdated=yes');
  });

  it('truncates history beyond the context budget and flags the omission', async () => {
    const body = 'x'.repeat(400);
    const entries = Array.from({ length: 12 }, (_, i) => ({
      kind: 'conversation' as const,
      id: i + 1,
      author: `reviewer${i}`,
      body: `${body} issue ${i}`,
      updatedAt: `2026-01-${String(i + 1).padStart(2, '0')}`,
    }));
    const github = createGithub({ getReviewHistory: jest.fn().mockResolvedValue(entries) });

    const context = await buildReviewContext(github, 'o', 'r', 1, 'sha', []);

    expect(context).toContain('[Some history omitted due to context limits.]');
    expect(context.length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS);
  });

  it('returns a neutral marker when there is no prior feedback', async () => {
    const github = createGithub({ getReviewHistory: jest.fn().mockResolvedValue([]) });
    expect(await buildReviewContext(github, 'o', 'r', 1, 'sha', [])).toContain('[No prior feedback]');
  });
});

describe('reviewContextBuilder helpers', () => {
  it('dedupes repeated entries by stable reference', () => {
    const items = buildHistoryThreads([
      { kind: 'conversation', id: 1, author: 'a', body: 'first version', updatedAt: '2026-01-01' },
      { kind: 'conversation', id: 1, author: 'a', body: 'edited version', updatedAt: '2026-01-02' },
    ]);
    expect(items).toHaveLength(1);
    expect(items[0].body).toBe('edited version');
  });

  it('detects command-only bodies', () => {
    expect(isNoiseBody('/lgtm')).toBe(true);
    expect(isNoiseBody('  /approve ')).toBe(true);
    expect(isNoiseBody('Sure')).toBe(false);
    expect(isNoiseBody('Please add a test')).toBe(false);
  });

  it('extracts a line-numbered window around an anchor', () => {
    const content = Array.from({ length: 50 }, (_, i) => `row ${i + 1}`).join('\n');
    const window = extractCodeWindow(content, 25, { maxLines: 10, maxChars: 500, linesBeforeAnchor: 2 });

    expect(window.text).toContain('[L25] row 25');
    expect(window.start).toBe(23);
    expect(window.truncated).toBe(true);
  });

  it('sinks feedback that is not on a changed file and has no replies', () => {
    const [first] = prioritizeHistory(
      [
        { reference: 'conversation:1', kind: 'conversation', author: 'a', body: 'b', updatedAt: '2026-03-01', replies: [] },
        { reference: 'inline:2', kind: 'inline', author: 'b', body: 'c', updatedAt: '2026-01-01', path: 'src/app.ts', replies: [] },
      ],
      ['src/app.ts'],
      'bot'
    );
    expect(first.reference).toBe('inline:2');
  });
});

