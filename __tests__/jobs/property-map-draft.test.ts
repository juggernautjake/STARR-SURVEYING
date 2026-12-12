// A name typed into a point's panel must survive the reload that follows a type/status/layer change.
import { describe, it, expect } from 'vitest';
import { refreshPointDraft } from '@/lib/jobs/property-map';

const base = { id: 'p1', title: 'Point of interest', notes: '' };

describe('refreshPointDraft', () => {
  it('keeps a typed name when the same point reloads with the old name', () => {
    const typed = { title: 'Building 7', notes: '' };
    expect(refreshPointDraft(typed, base, { ...base })).toEqual({ title: 'Building 7', notes: '' });
  });

  it('takes the server values for fields nobody edited', () => {
    const draft = { title: 'Point of interest', notes: '' };
    const server = { id: 'p1', title: 'Building 7', notes: 'NE corner' };
    expect(refreshPointDraft(draft, base, server)).toEqual({ title: 'Building 7', notes: 'NE corner' });
  });

  it('keeps edited notes while refreshing an untouched name', () => {
    const draft = { title: 'Point of interest', notes: 'typed note' };
    const server = { id: 'p1', title: 'Fence', notes: '' };
    expect(refreshPointDraft(draft, base, server)).toEqual({ title: 'Fence', notes: 'typed note' });
  });

  it('starts fresh when a different point is selected', () => {
    const typed = { title: 'Building 7', notes: 'x' };
    const other = { id: 'p2', title: 'Well', notes: '' };
    expect(refreshPointDraft(typed, base, other)).toEqual({ title: 'Well', notes: '' });
  });

  it('starts fresh with no earlier draft', () => {
    expect(refreshPointDraft(null, null, base)).toEqual({ title: 'Point of interest', notes: '' });
  });
});
