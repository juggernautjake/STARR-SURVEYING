import { describe, it, expect } from 'vitest';
import { sameNameOnJob } from '@/lib/jobs/property-map';

// Owner, 2026-12-12: the same name twice is allowed but must be confirmed, and only within one job.
describe('sameNameOnJob', () => {
  const job = [
    { id: 'a', title: 'Building 7' },
    { id: 'b', title: 'Fence corner' },
    { id: 'c', title: ' building 7 ' },
  ];

  it('finds the other points on the job with that name, ignoring case and spaces', () => {
    expect(sameNameOnJob(job, 'b', 'BUILDING 7').map((p) => p.id)).toEqual(['a', 'c']);
  });

  it('never counts the point being renamed', () => {
    expect(sameNameOnJob(job, 'a', 'Building 7').map((p) => p.id)).toEqual(['c']);
  });

  it('finds nothing for a new name or an empty one', () => {
    expect(sameNameOnJob(job, 'a', 'Well')).toEqual([]);
    expect(sameNameOnJob(job, 'a', '   ')).toEqual([]);
  });

});
