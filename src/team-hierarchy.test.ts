import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { narrowFilter } from './scope';
import { TeamHierarchy, type HierarchyPerson } from './team-hierarchy';

const p = (id: string, orgRole: string, branchId: string, extra: Partial<HierarchyPerson> = {}): HierarchyPerson => ({
  id,
  name: id,
  orgRole,
  branchId,
  ...extra,
});
const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id);

const tree = new TeamHierarchy(
  [
    p('bh', 'BUSINESS_HEAD', 'b1'),
    p('rh', 'REGIONAL_HEAD', 'b1', { managerId: 'bh' }),
    p('ah', 'AREA_HEAD', 'b1', { managerId: 'rh' }),
    p('bm1', 'BRANCH_MANAGER', 'b1', { managerId: 'ah' }),
    p('sm1', 'SALES_MANAGER', 'b1', { managerId: 'bm1' }),
    p('am1', 'ACQUISITION_MANAGER', 'b1', { managerId: 'bm1', supervisorId: 'sm1' }),
    p('am2', 'ACQUISITION_MANAGER', 'b1', { managerId: 'bm1' }),
    p('bm2', 'BRANCH_MANAGER', 'b2'),
    p('bm3', 'BRANCH_MANAGER', 'b3'),
    p('am4', 'ACQUISITION_MANAGER', 'b4'),
  ],
  [
    { id: 'b1', name: 'B1', code: 'B1', cityId: 'c1' },
    { id: 'b2', name: 'B2', code: 'B2', cityId: 'c1' },
    { id: 'b3', name: 'B3', code: 'B3', cityId: 'c2' },
    { id: 'b4', name: 'B4', code: 'B4', cityId: 'c3' },
    { id: 'b5', name: 'B5', code: 'B5', cityId: 'c1' },
  ],
  [
    { id: 'c1', name: 'C1', stateId: 's1' },
    { id: 'c2', name: 'C2', stateId: 's1' },
    { id: 'c3', name: 'C3', stateId: 's2' },
  ],
);
const get = (id: string) => tree.byId.get(id)!;
const level = (id: string) => tree.nextLevel(tree.under(get(id)), tree.groupsByBranch(get(id)));

describe('team hierarchy', () => {
  it('counts only lower ranks inside each scope', () => {
    assert.equal(tree.under(get('bh')).length, 9);
    assert.deepEqual(ids(tree.under(get('ah'))), ['bm1', 'bm2', 'sm1', 'am1', 'am2']);
    assert.deepEqual(ids(tree.under(get('bm1'))), ['sm1', 'am1', 'am2']);
    assert.deepEqual(ids(tree.under(get('sm1'))), ['am1']);
    assert.deepEqual(tree.under(get('am1')), []);
  });

  it('leaves heads out of branch staff', () => {
    assert.deepEqual(ids(tree.inBranch('b1')), ['bm1', 'sm1', 'am1', 'am2']);
  });

  it('shows the next level and groups uncovered staff by branch', () => {
    assert.deepEqual(ids(level('bh').people), ['rh']);
    assert.deepEqual(ids(level('bh').branches), ['b4']);
    assert.deepEqual(ids(level('rh').people), ['ah']);
    assert.deepEqual(ids(level('rh').branches), ['b3']);
    assert.deepEqual(ids(level('ah').branches), ['b1', 'b2']);
    assert.deepEqual(ids(level('bm1').people), ['sm1', 'am2']);
  });

  it('opens a branch on its manager and the level under them', () => {
    assert.deepEqual(ids(tree.branchLevel(tree.inBranch('b1'))), ['bm1', 'sm1', 'am2']);
    assert.deepEqual(ids(tree.branchLevel(tree.inBranch('b4'))), ['am4']);
  });

  it('adds empty branches only where no head covers them', () => {
    const all = ['b1', 'b2', 'b3', 'b4', 'b5'];
    assert.deepEqual(ids(tree.nextLevel(tree.under(get('bh')), true, all).branches), ['b4']);
    assert.deepEqual(ids(tree.nextLevel(tree.under(get('ah')), true, ['b5']).branches), ['b1', 'b2', 'b5']);
  });

  it('walks up the reporting line, falling back to area', () => {
    assert.deepEqual(ids(tree.ancestors(get('am1'))), ['bh', 'rh', 'ah', 'bm1', 'sm1']);
    assert.deepEqual(ids(tree.ancestors(get('bm2'))), ['bh', 'rh', 'ah']);
  });

  it('ignores reporting links that point sideways or up', () => {
    const loop = new TeamHierarchy(
      [p('x', 'SALES_MANAGER', 'b1', { managerId: 'y' }), p('y', 'SALES_MANAGER', 'b1', { managerId: 'x' })],
      [],
      [],
    );
    assert.deepEqual(loop.under(loop.byId.get('x')!), []);
    assert.deepEqual(loop.ancestors(loop.byId.get('x')!), []);
  });
});

describe('narrowFilter', () => {
  it('keeps the scope condition when a query filter uses the same field', () => {
    const filter: Record<string, unknown> = { branchId: 'mine' };
    narrowFilter(filter, 'branchId', 'other');
    narrowFilter(filter, 'cityId', 'c1');
    assert.deepEqual(filter, { branchId: 'mine', cityId: 'c1', $and: [{ branchId: 'other' }] });
  });
});
