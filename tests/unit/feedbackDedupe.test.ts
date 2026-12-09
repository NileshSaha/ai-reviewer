import { isStillOpenDuplicate, tokenOverlap } from '../../src/modules/review/domain/feedbackDedupe';
import { FeedbackAssessment } from '../../src/modules/ai/application/aiTypes';

const stillOpen: FeedbackAssessment[] = [
  {
    reference: 'inline:1',
    status: 'still_open',
    file: 'src/app.ts',
    line: 10,
    note: 'authorization check still missing on the update endpoint',
  },
];

describe('feedbackDedupe', () => {
  it('suppresses a restated still-open finding on the same file and line', () => {
    const duplicate = isStillOpenDuplicate(
      {
        severity: 'major',
        file: 'src/app.ts',
        line: 10,
        description: 'authorization check missing on update endpoint',
      },
      stillOpen
    );

    expect(duplicate).toBe(true);
  });

  it('matches files regardless of a leading ./ prefix', () => {
    expect(
      isStillOpenDuplicate(
        { severity: 'major', file: './src/app.ts', line: 10, description: 'authorization check missing' },
        stillOpen
      )
    ).toBe(true);
  });

  it('keeps a new finding on the same file at a different line', () => {
    expect(
      isStillOpenDuplicate(
        { severity: 'major', file: 'src/app.ts', line: 99, description: 'authorization check missing' },
        stillOpen
      )
    ).toBe(false);
  });

  it('keeps unrelated findings even on the same line', () => {
    expect(
      isStillOpenDuplicate(
        { severity: 'minor', file: 'src/app.ts', line: 10, description: 'variable naming is inconsistent' },
        stillOpen
      )
    ).toBe(false);
  });

  it('ignores addressed and cannot_verify assessments', () => {
    const issue = {
      severity: 'major' as const,
      file: 'src/app.ts',
      line: 10,
      description: 'authorization check missing on update endpoint',
    };

    expect(isStillOpenDuplicate(issue, [{ ...stillOpen[0], status: 'addressed' }])).toBe(false);
    expect(isStillOpenDuplicate(issue, [{ ...stillOpen[0], status: 'cannot_verify' }])).toBe(false);
  });

  it('treats an evidence-free still-open note as a duplicate on the same line', () => {
    const [finding] = stillOpen;
    expect(isStillOpenDuplicate(
      { severity: 'major', file: 'src/app.ts', line: 10, description: 'anything' },
      [{ ...finding, note: undefined }]
    )).toBe(true);
  });

  it('computes overlap of significant tokens', () => {
    expect(tokenOverlap('missing authorization check', 'authorization check missing')).toBe(1);
    expect(tokenOverlap('missing authorization', 'unrelated performance issue')).toBe(0);
  });
});
