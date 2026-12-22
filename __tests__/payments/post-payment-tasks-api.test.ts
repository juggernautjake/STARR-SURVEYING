// The "Paid — needs action" task API — source-lock (admin-gated, open-only list, close-with-proof).
// Gating is asserted here and by the route-authorization sweep; these lock the behaviour.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.join(__dirname, '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

describe('GET /api/admin/post-payment-tasks', () => {
  const SRC = read('app/api/admin/post-payment-tasks/route.ts');
  it('is admin-gated', () => {
    expect(SRC).toMatch(/isAdmin\(session\.user\.roles\)/);
    expect(SRC).toMatch(/'Forbidden'/);
  });
  it('lists open tasks, newest first, capped', () => {
    expect(SRC).toMatch(/\.eq\('status', 'open'\)/);
    expect(SRC).toMatch(/\.order\('created_at', \{ ascending: false \}\)/);
    expect(SRC).toMatch(/\.limit\(200\)/);
  });
  it('joins job context in a second query', () => {
    expect(SRC).toMatch(/\.from\('jobs'\)[\s\S]*\.in\('id', jobIds\)/);
  });
});

describe('POST /api/admin/post-payment-tasks/[id]/done', () => {
  const SRC = read('app/api/admin/post-payment-tasks/[id]/done/route.ts');
  it('is admin-gated', () => {
    expect(SRC).toMatch(/isAdmin\(session\.user\.roles\)/);
    expect(SRC).toMatch(/'Forbidden'/);
  });
  it('records the proof and who closed it', () => {
    expect(SRC).toMatch(/status: 'done'/);
    expect(SRC).toMatch(/reference:/);
    expect(SRC).toMatch(/done_by: session\.user\.email/);
    expect(SRC).toMatch(/done_at:/);
  });
  it('only closes an open task (a second click cannot re-stamp)', () => {
    expect(SRC).toMatch(/\.eq\('status', 'open'\)/);
  });
});
