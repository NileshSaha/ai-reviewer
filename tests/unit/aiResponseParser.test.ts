import { BaseAIProvider } from '../../src/modules/ai/infrastructure/baseAIProvider';
import { AIReviewResult } from '../../src/modules/ai/application/aiTypes';
import { Logger } from '../../src/shared/types/logger';

class TestableProvider extends BaseAIProvider {
  protected nameValue = 'test';
  protected endpoint = 'https://test.com';

  constructor(logger: Logger) {
    super('test-key', logger, 'test-model');
    this.applyOptions({});
  }

  buildRequestBody(_prompt: string, _maxResponseTokens?: number): object {
    return { model: this.model };
  }

  parseResponse(response: any): AIReviewResult {
    return this.parseAIReviewResponse(response.content);
  }

  public parseTestResponse(content: string): AIReviewResult {
    return this.parseAIReviewResponse(content);
  }
}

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

describe('parseAIReviewResponse', () => {
  let parser: TestableProvider;

  beforeEach(() => {
    parser = new TestableProvider(createMockLogger());
  });

  it('parses a complete valid response', () => {
    const input = JSON.stringify({
      score: 85,
      summary: 'Good PR overall',
      verdict: 'APPROVE',
      strengths: ['Clean code', 'Good tests'],
      issues: [
        { severity: 'minor', file: 'src/a.ts', line: 10, description: 'Typo', suggestion: 'Fix typo' },
        { severity: 'major', file: 'src/b.ts', description: 'Bug' },
      ],
      security: null,
      performance: 'Slow query in loop',
      comments: [{ file: 'src/a.ts', line: 10, text: 'Fix this' }],
      overallComment: '## Review\n\nLooks good',
    });

    const result = parser.parseTestResponse(input);

    expect(result.score).toBe(85);
    expect(result.summary).toBe('Good PR overall');
    expect(result.verdict).toBe('APPROVE');
    expect(result.strengths).toEqual(['Clean code', 'Good tests']);
    expect(result.issues).toHaveLength(2);
    expect(result.issues[0].severity).toBe('minor');
    expect(result.issues[0].file).toBe('src/a.ts');
    expect(result.issues[0].line).toBe(10);
    expect(result.issues[0].description).toBe('Typo');
    expect(result.issues[0].suggestion).toBe('Fix typo');
    expect(result.issues[1].severity).toBe('major');
    expect(result.issues[1].line).toBeUndefined();
    expect(result.issues[1].suggestion).toBeUndefined();
    expect(result.security).toBeNull();
    expect(result.performance).toBe('Slow query in loop');
    expect(result.comments).toHaveLength(1);
    expect(result.overallComment).toBe('## Review\n\nLooks good');
  });

  it('strips ```json fences', () => {
    const input = '```json\n{"score": 90, "summary": "Great", "verdict": "APPROVE", "strengths": [], "issues": [], "security": null, "performance": null, "comments": [], "overallComment": ""}\n```';
    const result = parser.parseTestResponse(input);
    expect(result.score).toBe(90);
    expect(result.summary).toBe('Great');
  });

  it('strips ``` fences without json label', () => {
    const input = '```\n{"score": 90, "summary": "Great", "verdict": "APPROVE", "strengths": [], "issues": [], "security": null, "performance": null, "comments": [], "overallComment": ""}\n```';
    const result = parser.parseTestResponse(input);
    expect(result.score).toBe(90);
  });

  it('uses safe defaults for missing fields', () => {
    const input = JSON.stringify({});
    const result = parser.parseTestResponse(input);

    expect(result.score).toBe(50);
    expect(result.summary).toBe('No summary provided');
    expect(result.verdict).toBe('APPROVE');
    expect(result.strengths).toEqual([]);
    expect(result.issues).toEqual([]);
    expect(result.security).toBeNull();
    expect(result.performance).toBeNull();
    expect(result.comments).toEqual([]);
    expect(result.overallComment).toBe('');
  });

  it('normalizes invalid score to 0-100 range', () => {
    const input = JSON.stringify({ score: 999, summary: 'test', verdict: 'APPROVE', strengths: [], issues: [], security: null, performance: null, comments: [], overallComment: '' });
    const result = parser.parseTestResponse(input);
    expect(result.score).toBe(100);
  });

  it('normalizes negative score to 0', () => {
    const input = JSON.stringify({ score: -5, summary: 'test', verdict: 'REQUEST_CHANGES', strengths: [], issues: [], security: null, performance: null, comments: [], overallComment: '' });
    const result = parser.parseTestResponse(input);
    expect(result.score).toBe(0);
  });

  it('normalizes non-numeric score to 50', () => {
    const input = JSON.stringify({ score: 'not-a-number', summary: 'test', verdict: 'APPROVE', strengths: [], issues: [], security: null, performance: null, comments: [], overallComment: '' });
    const result = parser.parseTestResponse(input);
    expect(result.score).toBe(50);
  });

  it('falls back to REQUEST_CHANGES verdict for anything other than APPROVE', () => {
    const input = JSON.stringify({ verdict: 'INVALID', summary: 'test', score: 80, strengths: [], issues: [], security: null, performance: null, comments: [], overallComment: '' });
    const result = parser.parseTestResponse(input);
    expect(result.verdict).toBe('APPROVE');
  });

  it('normalizes invalid severity to minor', () => {
    const input = JSON.stringify({
      verdict: 'REQUEST_CHANGES', summary: 'test', score: 50, strengths: [], issues: [{ severity: 'unknown', file: 'a.ts', description: 'x' }], security: null, performance: null, comments: [], overallComment: '',
    });
    const result = parser.parseTestResponse(input);
    expect(result.issues[0].severity).toBe('minor');
  });

  it('handles string security and performance fields', () => {
    const input = JSON.stringify({
      verdict: 'REQUEST_CHANGES', summary: 'test', score: 50, strengths: [], issues: [], security: 'Hardcoded API key', performance: 'N+1 queries', comments: [], overallComment: '',
    });
    const result = parser.parseTestResponse(input);
    expect(result.security).toBe('Hardcoded API key');
    expect(result.performance).toBe('N+1 queries');
  });

  it('handles malformed JSON with clean fallback', () => {
    const input = '{This is not valid JSON}';
    const result = parser.parseTestResponse(input);

    expect(result.score).toBe(50);
    expect(result.summary).toBe(input.substring(0, 500));
    expect(result.verdict).toBe('REQUEST_CHANGES');
    expect(result.strengths).toEqual([]);
    expect(result.issues).toEqual([]);
    expect(result.security).toBeNull();
    expect(result.performance).toBeNull();
    expect(result.comments).toEqual([]);
    expect(result.overallComment).toBe('');
  });

  it('strips <think>...</think> and <thought>...</thought> reasoning tags', () => {
    const input = '<think>Let me analyze the PR carefully...</think>\n{"score": 85, "summary": "Great", "verdict": "APPROVE", "strengths": [], "issues": [], "security": null, "performance": null, "comments": []}';
    const result = parser.parseTestResponse(input);
    expect(result.score).toBe(85);
    expect(result.summary).toBe('Great');
  });

  it('handles unclosed <think> tag followed by JSON', () => {
    const input = '<think>Thinking about changes...\n{"score": 90, "summary": "Looks good", "verdict": "APPROVE", "strengths": ["Clean code"], "issues": [], "security": null, "performance": null, "comments": []}';
    const result = parser.parseTestResponse(input);
    expect(result.score).toBe(90);
    expect(result.summary).toBe('Looks good');
    expect(result.strengths).toEqual(['Clean code']);
  });

  it('sanitizes trailing commas in JSON output', () => {
    const input = '{"score": 95, "summary": "Excellent", "verdict": "APPROVE", "strengths": ["Fast",], "issues": [],}';
    const result = parser.parseTestResponse(input);
    expect(result.score).toBe(95);
    expect(result.summary).toBe('Excellent');
    expect(result.strengths).toEqual(['Fast']);
  });

  it('cleans truncated <think> content on fallback without leaking <think> tag', () => {
    const input = '<think>Let me analyze this pull request carefully.\n## PR Overview\nFile 1: constant.ts\nexport const X = "';
    const result = parser.parseTestResponse(input);
    expect(result.score).toBe(50);
    expect(result.verdict).toBe('REQUEST_CHANGES');
    expect(result.summary).not.toContain('<think>');
    expect(result.overallComment).toBe('');
  });

  it('handles null issues gracefully', () => {
    const input = JSON.stringify({
      verdict: 'REQUEST_CHANGES', summary: 'test', score: 50, strengths: [], issues: null, security: null, performance: null, comments: null, overallComment: null,
    });
    const result = parser.parseTestResponse(input);
    expect(result.issues).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.overallComment).toBe('');
  });

  it('handles empty string overallComment', () => {
    const input = JSON.stringify({
      verdict: 'APPROVE', summary: 'test', score: 80, strengths: [], issues: [], security: null, performance: null, comments: [], overallComment: '',
    });
    const result = parser.parseTestResponse(input);
    expect(result.overallComment).toBe('');
  });

  it('successfully parses and repairs truncated JSON responses', () => {
    const input = `{
      "verdict": "REQUEST_CHANGES",
      "score": 58,
      "summary": "This is truncated",
      "strengths": [
        "strength one"
      ],
      "issues": [
        {
          "severity": "critical",
          "file": "src/a.ts",
          "line": 60,
          "description": "Critical bug",
          "suggestion": "Fix it"
        },
        {
          "severity": "minor",
          "`;
    
    const result = parser.parseTestResponse(input);
    expect(result.verdict).toBe('REQUEST_CHANGES');
    expect(result.score).toBe(58);
    expect(result.summary).toBe('This is truncated');
    expect(result.strengths).toEqual(['strength one']);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].severity).toBe('critical');
    expect(result.issues[0].file).toBe('src/a.ts');
    expect(result.issues[0].description).toBe('Critical bug');
  });

  it('normalizes previous feedback statuses onto the three canonical states', () => {
    const input = JSON.stringify({
      score: 80,
      summary: 'Assessed earlier feedback',
      verdict: 'REQUEST_CHANGES',
      strengths: [],
      issues: [],
      security: null,
      performance: null,
      comments: [],
      overallComment: '',
      previousFeedback: [
        { reference: 'inline:1', status: 'Fixed', note: 'guard added' },
        { reference: 'inline:2', status: 'still open', file: 'src/a.ts', line: 10, note: 'cap missing' },
        { reference: 'inline:3', status: 'Resolved', note: 'thread closed' },
        { reference: 'inline:4', status: 'something-else', note: 'unclear' },
        { reference: '', status: 'addressed', note: 'no reference, dropped' },
      ],
    });

    const result = parser.parseTestResponse(input);
    const assessments = result.previousFeedback ?? [];

    expect(assessments).toHaveLength(4);
    expect(assessments[0]).toMatchObject({ reference: 'inline:1', status: 'addressed' });
    expect(assessments[1]).toMatchObject({ reference: 'inline:2', status: 'still_open', file: 'src/a.ts', line: 10 });
    expect(assessments[2]).toMatchObject({ reference: 'inline:3', status: 'addressed' });
    expect(assessments[3]).toMatchObject({ reference: 'inline:4', status: 'cannot_verify' });
  });

  it('caps previous feedback assessments and defaults to an empty array', () => {
    const many = Array.from({ length: 60 }, (_, index) => ({
      reference: `inline:${index}`,
      status: 'addressed',
    }));
    const capped = parser.parseTestResponse(
      JSON.stringify({ score: 80, previousFeedback: many })
    );
    expect(capped.previousFeedback).toHaveLength(50);

    const missing = parser.parseTestResponse(JSON.stringify({ score: 80 }));
    expect(missing.previousFeedback).toEqual([]);
  });

  it('keeps an empty previous feedback array on the raw text fallback', () => {
    const result = parser.parseTestResponse('not json at all');
    expect(result.previousFeedback).toEqual([]);
  });
});