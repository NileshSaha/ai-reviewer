jest.mock('@octokit/rest', () => {
  const users = { getAuthenticated: jest.fn() };
  const rateLimit = { get: jest.fn() };
  const pulls = {
    listReviews: jest.fn(),
    listReviewComments: jest.fn(),
    createReview: jest.fn(),
    get: jest.fn(),
    listFiles: jest.fn(),
  };
  const issues = { listComments: jest.fn() };
  const repos = { getContent: jest.fn() };
  const Octokit = jest.fn().mockImplementation(() => ({ users, rateLimit, pulls, issues, repos }));
  return { Octokit };
});

import { Octokit } from '@octokit/rest';
import { OctokitGitHubClient } from '../../src/modules/github/infrastructure/octokitGitHubClient';
import { Logger } from '../../src/shared/types/logger';
import { Clock } from '../../src/shared/types/clock';

function createMockLogger(): Logger {
  const noop = (..._: any[]) => {};
  return {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    withContext: () => createMockLogger(),
  };
}

function createMockClock(): Clock {
  return {
    now: () => new Date('2026-08-19T10:00:00Z'),
    nowISO: () => '2026-08-19T10:00:00.000Z',
    nowUnix: () => 1787133600,
  };
}

function getMockedClient() {
  return (Octokit as unknown as jest.Mock).mock.results[
    (Octokit as unknown as jest.Mock).mock.results.length - 1
  ].value as {
    pulls: { listReviews: jest.Mock; listReviewComments: jest.Mock };
    issues: { listComments: jest.Mock };
    repos: { getContent: jest.Mock };
  };
}

function createClient() {
  const client = new OctokitGitHubClient('pat', createMockLogger(), createMockClock());
  return { client, mocked: getMockedClient() };
}

describe('OctokitGitHubClient.getReviewHistory', () => {
  let sut: ReturnType<typeof createClient>;

  beforeEach(() => {
    jest.clearAllMocks();
    sut = createClient();
    sut.mocked.pulls.listReviews.mockResolvedValue({ data: [] });
    sut.mocked.pulls.listReviewComments.mockResolvedValue({ data: [] });
    sut.mocked.issues.listComments.mockResolvedValue({ data: [] });
  });

  it('collects reviews, inline threads and conversation comments from every participant', async () => {
    sut.mocked.pulls.listReviews.mockResolvedValue({
      data: [
        {
          id: 300,
          user: { login: 'alice' },
          body: 'Overall feedback',
          state: 'CHANGES_REQUESTED',
          submitted_at: '2026-01-03T00:00:00Z',
          updated_at: '2026-01-03T00:00:00Z',
        },
        { id: 301, user: { login: 'bob' }, body: '', state: 'APPROVED', submitted_at: '2026-01-04T00:00:00Z' },
      ],
    });
    sut.mocked.pulls.listReviewComments.mockResolvedValue({
      data: [
        {
          id: 100,
          user: { login: 'alice' },
          body: 'Root comment',
          path: 'src/a.ts',
          line: 12,
          original_line: 10,
          pull_request_review_id: 300,
          updated_at: '2026-01-03T00:00:00Z',
        },
        {
          id: 101,
          user: { login: 'author' },
          body: 'Reply with rationale',
          path: 'src/a.ts',
          line: null,
          original_line: 10,
          in_reply_to_id: 100,
          pull_request_review_id: 300,
          updated_at: '2026-01-04T00:00:00Z',
        },
      ],
    });
    sut.mocked.issues.listComments.mockResolvedValue({
      data: [{ id: 200, user: { login: 'carol' }, body: 'Conversation note', created_at: '2026-01-05T00:00:00Z' }],
    });

    const entries = await sut.client.getReviewHistory('o', 'r', 1);

    // The body-less APPROVED review is dropped, everything else is kept.
    expect(entries).toHaveLength(4);

    const [root, reply] = entries.filter((entry) => entry.kind === 'inline');
    expect(root).toMatchObject({
      id: 100,
      author: 'alice',
      path: 'src/a.ts',
      line: 12,
      originalLine: 10,
      threadId: 100,
      reviewId: 300,
      outdated: false,
    });
    expect(reply).toMatchObject({ id: 101, replyToId: 100, threadId: 100, outdated: true });

    expect(entries.find((entry) => entry.kind === 'review')).toMatchObject({
      id: 300,
      author: 'alice',
      state: 'CHANGES_REQUESTED',
    });
    expect(entries.find((entry) => entry.kind === 'conversation')).toMatchObject({
      id: 200,
      author: 'carol',
      updatedAt: '2026-01-05T00:00:00Z',
    });
  });

  it('paginates until a short page is returned', async () => {
    const fullPage = Array.from({ length: 100 }, (_, index) => ({
      id: 1000 + index,
      user: { login: 'reviewer' },
      body: `comment ${index}`,
      path: 'src/a.ts',
      line: 1,
      updated_at: '2026-01-01T00:00:00Z',
    }));
    sut.mocked.pulls.listReviewComments
      .mockResolvedValueOnce({ data: fullPage })
      .mockResolvedValue({ data: [] });

    const entries = await sut.client.getReviewHistory('o', 'r', 1);

    expect(entries.filter((entry) => entry.kind === 'inline')).toHaveLength(100);
    expect(sut.mocked.pulls.listReviewComments).toHaveBeenCalledTimes(2);
    expect(sut.mocked.pulls.listReviewComments.mock.calls[1][0].page).toBe(2);
  });
});

describe('OctokitGitHubClient.getFileAtCommit', () => {
  let sut: ReturnType<typeof createClient>;

  beforeEach(() => {
    jest.clearAllMocks();
    sut = createClient();
  });

  it('decodes a file at a ref', async () => {
    sut.mocked.repos.getContent.mockResolvedValue({
      data: { type: 'file', encoding: 'base64', content: Buffer.from('current code').toString('base64') },
    });

    expect(await sut.client.getFileAtCommit('o', 'r', 'src/a.ts', 'sha')).toBe('current code');
    expect(sut.mocked.repos.getContent).toHaveBeenCalledWith({
      owner: 'o',
      repo: 'r',
      path: 'src/a.ts',
      ref: 'sha',
    });
  });

  it('returns null for directories and missing paths', async () => {
    sut.mocked.repos.getContent.mockResolvedValueOnce({ data: [{ type: 'file' }] });
    expect(await sut.client.getFileAtCommit('o', 'r', 'src', 'sha')).toBeNull();

    sut.mocked.repos.getContent.mockRejectedValueOnce(
      Object.assign(new Error('Not Found'), { status: 404 })
    );
    expect(await sut.client.getFileAtCommit('o', 'r', 'gone.ts', 'sha')).toBeNull();
  });

  it('rethrows non-404 failures', async () => {
    sut.mocked.repos.getContent.mockRejectedValueOnce(
      Object.assign(new Error('Unprocessable Entity'), { status: 422 })
    );
    await expect(sut.client.getFileAtCommit('o', 'r', 'src/a.ts', 'sha')).rejects.toThrow(
      'Unprocessable Entity'
    );
  });
});

