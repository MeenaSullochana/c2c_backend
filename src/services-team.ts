import type { Request } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiException } from './http-error';
import { UserModel } from './models';
import {
  AttendanceModel,
  BranchModel,
  CityModel,
  DesignationModel,
  EmployeeModel,
  LeadModel,
  LeaveRequestModel,
  LeaveTypeModel,
  StateModel,
} from './models-business';
import { CallLogModel } from './models-modules';
import { assertEmployeeInAccess, buildEmployeeAccessFilter, dateKey, parseObjectId, type LeadAccessContext } from './scope';
import { ORG_ROLES, PERMISSIONS } from './shared';
import { TeamHierarchy, byRank, isBranchStaff, rankOf, type HierarchyBranch, type HierarchyPerson } from './team-hierarchy';

const listQuery = z.object({
  branchId: z.string().min(1).optional(),
  underId: z.string().min(1).optional(),
  orgRole: z.enum(ORG_ROLES as unknown as [string, ...string[]]).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'ALL']).optional().default('ACTIVE'),
  search: z.string().trim().max(80).optional(),
});

const fullName = (row: { firstName?: string; lastName?: string }) =>
  `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim();

function canSeePerformance(req: Request): boolean {
  return req.authUser!.permissions.includes(PERMISSIONS.TEAM_PERFORMANCE_VIEW);
}

const dayStart = (key: string) => new Date(`${key}T00:00:00.000Z`);
const oid = (id: string) => new mongoose.Types.ObjectId(id);
const optionalId = (value: unknown) => (value ? String(value) : undefined);

type Person = HierarchyPerson & {
  employeeCode: string;
  email: string;
  phone: string;
  employmentType: string;
  designationId: string;
  status: string;
};

type Crumb = { kind: 'root' | 'employee' | 'branch'; id: string | null; name: string; orgRole?: string };

/** Loads everyone the viewer may see. All drill-down results come from this set only. */
async function loadTeam(req: Request) {
  const { tenantId, access, filter } = await buildEmployeeAccessFilter(req);
  const [employees, branches, cities, states] = await Promise.all([
    EmployeeModel.find(filter)
      .select(
        'employeeCode firstName lastName email phone orgRole employmentType designationId branchId managerId supervisorId scopeStateId scopeCityId status',
      )
      .lean()
      .exec(),
    BranchModel.find({ tenantId }).select('name code cityId status').lean().exec(),
    CityModel.find({ tenantId }).select('name stateId').lean().exec(),
    StateModel.find({ tenantId }).select('name code').lean().exec(),
  ]);
  const people: Person[] = employees.map((row) => ({
    id: String(row._id),
    name: fullName(row),
    orgRole: row.orgRole,
    branchId: String(row.branchId),
    managerId: optionalId(row.managerId),
    supervisorId: optionalId(row.supervisorId),
    scopeStateId: optionalId(row.scopeStateId),
    scopeCityId: optionalId(row.scopeCityId),
    employeeCode: row.employeeCode,
    email: row.email,
    phone: row.phone ?? '',
    employmentType: row.employmentType ?? 'INTERNAL',
    designationId: String(row.designationId),
    status: row.status,
  }));
  const tree = new TeamHierarchy(
    people,
    branches.map((row) => ({ id: String(row._id), name: row.name, code: row.code, cityId: String(row.cityId) })),
    cities.map((row) => ({ id: String(row._id), name: row.name, stateId: String(row.stateId) })),
  );
  const myId = req.authUser!.employeeId ?? '';
  const me = (tree.byId.get(myId) as Person | undefined) ?? null;
  // "Under me" means lower in the hierarchy: seniors who share my branch are left out.
  const team = (tree.people as Person[]).filter(
    (row) => row.id !== myId && (!me || rankOf(row.orgRole) > rankOf(me.orgRole)),
  );
  return {
    tenantId,
    access,
    tree,
    me,
    team,
    teamIds: new Set(team.map((row) => row.id)),
    activeBranchIds: branches.filter((row) => row.status !== 'INACTIVE').map((row) => String(row._id)),
    stateName: new Map(states.map((row) => [String(row._id), row.name])),
  };
}
type Team = Awaited<ReturnType<typeof loadTeam>>;

const active = (rows: HierarchyPerson[]) => (rows as Person[]).filter((row) => row.status === 'ACTIVE');

function underPerson(ctx: Team, person: HierarchyPerson): Person[] {
  return (ctx.tree.under(person) as Person[]).filter((row) => ctx.teamIds.has(row.id));
}

function inBranch(ctx: Team, branchId: string): Person[] {
  return ctx.tree.inBranch(branchId, ctx.team) as Person[];
}

function branchInScope(ctx: Team, access: LeadAccessContext, branchId: string): boolean {
  if (access.scope === 'ALL') return true;
  if (access.scope === 'STATE') return Boolean(access.stateId) && ctx.tree.stateOfBranch(branchId) === access.stateId;
  if (access.scope === 'CITY') return Boolean(access.cityId) && ctx.tree.cityOfBranch(branchId) === access.cityId;
  if (access.scope === 'BRANCH') return access.branchId === branchId;
  return inBranch(ctx, branchId).length > 0;
}

function requirePerson(ctx: Team, rawId: string): Person {
  const id = String(parseObjectId(rawId, 'employeeId'));
  if (!ctx.teamIds.has(id) && ctx.me?.id !== id) throw new ApiException(403, 'hrm.employee_out_of_scope');
  return ctx.tree.byId.get(id) as Person;
}

function requireBranch(ctx: Team, rawId: string): HierarchyBranch {
  const id = String(parseObjectId(rawId, 'branchId'));
  const branch = ctx.tree.branchById.get(id);
  if (!branch || !branchInScope(ctx, ctx.access, id)) throw new ApiException(403, 'hrm.employee_out_of_scope');
  return branch;
}

/** Today's attendance, pending leave and (with permission) lead and call figures for a set of people. */
async function loadFigures(req: Request, tenantId: mongoose.Types.ObjectId, people: HierarchyPerson[]) {
  const ids = people.map((row) => oid(row.id));
  const today = dateKey();
  const performance = canSeePerformance(req);
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const [designations, attendance, leaves, pendingLeaves, leadCounts, callCounts] = await Promise.all([
    DesignationModel.find({ tenantId }).select('name').lean().exec(),
    AttendanceModel.find({ tenantId, employeeId: { $in: ids }, dateKey: today }).lean().exec(),
    LeaveRequestModel.find({
      tenantId,
      employeeId: { $in: ids },
      status: 'APPROVED',
      startDate: { $lte: new Date(`${today}T23:59:59.999Z`) },
      endDate: { $gte: dayStart(today) },
    })
      .select('employeeId')
      .lean()
      .exec(),
    LeaveRequestModel.aggregate<{ _id: mongoose.Types.ObjectId; count: number }>([
      { $match: { tenantId, employeeId: { $in: ids }, status: 'PENDING' } },
      { $group: { _id: '$employeeId', count: { $sum: 1 } } },
    ]).exec(),
    performance
      ? LeadModel.aggregate<{ _id: mongoose.Types.ObjectId; count: number }>([
          { $match: { tenantId, assignedEmployeeId: { $in: ids } } },
          { $group: { _id: '$assignedEmployeeId', count: { $sum: 1 } } },
        ]).exec()
      : Promise.resolve([]),
    performance
      ? CallLogModel.aggregate<{ _id: mongoose.Types.ObjectId; calls: number; connected: number }>([
          { $match: { tenantId, employeeId: { $in: ids }, startedAt: { $gte: weekAgo } } },
          {
            $group: {
              _id: '$employeeId',
              calls: { $sum: 1 },
              connected: { $sum: { $cond: [{ $eq: ['$outcome', 'CONNECTED'] }, 1, 0] } },
            },
          },
        ]).exec()
      : Promise.resolve([]),
  ]);
  return {
    performance,
    designationName: new Map(designations.map((row) => [String(row._id), row.name])),
    attendanceBy: new Map(attendance.map((row) => [String(row.employeeId), row])),
    onLeave: new Set(leaves.map((row) => String(row.employeeId))),
    pendingBy: new Map(pendingLeaves.map((row) => [String(row._id), row.count])),
    leadsBy: new Map(leadCounts.map((row) => [String(row._id), row.count])),
    callsBy: new Map(callCounts.map((row) => [String(row._id), row])),
  };
}
type Figures = Awaited<ReturnType<typeof loadFigures>>;

function figuresFor(figures: Figures, people: HierarchyPerson[]) {
  let assignedLeads = 0;
  let calls7d = 0;
  let connected7d = 0;
  for (const row of people) {
    assignedLeads += figures.leadsBy.get(row.id) ?? 0;
    calls7d += figures.callsBy.get(row.id)?.calls ?? 0;
    connected7d += figures.callsBy.get(row.id)?.connected ?? 0;
  }
  return { assignedLeads, calls7d, connected7d };
}

function todayOf(figures: Figures, id: string) {
  if (figures.onLeave.has(id)) return 'ON_LEAVE';
  const record = figures.attendanceBy.get(id);
  if (!record) return 'NOT_MARKED';
  return record.clockOutAt ? 'CLOCKED_OUT' : 'CLOCKED_IN';
}

function summarize(figures: Figures, people: HierarchyPerson[]) {
  const byRole: Record<string, number> = {};
  let clockedIn = 0;
  let onLeave = 0;
  let notMarked = 0;
  let pendingLeaves = 0;
  for (const row of people) {
    byRole[row.orgRole] = (byRole[row.orgRole] ?? 0) + 1;
    const today = todayOf(figures, row.id);
    if (today === 'ON_LEAVE') onLeave += 1;
    else if (today === 'NOT_MARKED') notMarked += 1;
    else clockedIn += 1;
    pendingLeaves += figures.pendingBy.get(row.id) ?? 0;
  }
  return {
    total: people.length,
    byRole,
    clockedIn,
    onLeave,
    notMarked,
    pendingLeaves,
    ...(figures.performance ? figuresFor(figures, people) : {}),
  };
}

function areaName(ctx: Team, row: HierarchyPerson): string {
  if (row.orgRole === 'REGIONAL_HEAD') return ctx.stateName.get(ctx.tree.stateOf(row) ?? '') ?? '';
  if (row.orgRole === 'AREA_HEAD') return ctx.tree.cityById.get(ctx.tree.cityOf(row) ?? '')?.name ?? '';
  return ctx.tree.branchById.get(row.branchId)?.name ?? '';
}

function member(ctx: Team, figures: Figures, row: Person) {
  const below = active(underPerson(ctx, row));
  return {
    kind: 'employee' as const,
    id: row.id,
    employeeCode: row.employeeCode,
    name: row.name,
    orgRole: row.orgRole,
    employmentType: row.employmentType,
    designation: figures.designationName.get(row.designationId) ?? '',
    branchId: row.branchId,
    branchName: ctx.tree.branchById.get(row.branchId)?.name ?? '',
    areaName: areaName(ctx, row),
    phone: row.phone,
    email: row.email,
    status: row.status,
    today: todayOf(figures, row.id),
    pendingLeaves: figures.pendingBy.get(row.id) ?? 0,
    underCount: below.length,
    canDrill: below.length > 0,
    ...(figures.performance
      ? { ...figuresFor(figures, [row]), team: figuresFor(figures, [row, ...below]) }
      : {}),
  };
}

function branchNode(ctx: Team, figures: Figures, branch: HierarchyBranch) {
  const staff = active(inBranch(ctx, branch.id));
  const head = staff.find((row) => row.orgRole === 'BRANCH_MANAGER');
  return {
    kind: 'branch' as const,
    id: branch.id,
    name: branch.name,
    code: branch.code,
    cityName: ctx.tree.cityById.get(branch.cityId)?.name ?? '',
    stateName: ctx.stateName.get(ctx.tree.stateOfBranch(branch.id) ?? '') ?? '',
    manager: head ? { id: head.id, name: head.name, employeeCode: head.employeeCode } : null,
    underCount: staff.length,
    canDrill: true,
    summary: summarize(figures, staff),
  };
}

const personCrumb = (row: HierarchyPerson): Crumb => ({
  kind: 'employee',
  id: row.id,
  name: row.name,
  orgRole: row.orgRole,
});
const branchCrumb = (row: HierarchyBranch): Crumb => ({ kind: 'branch', id: row.id, name: row.name });

/** Path from the viewer's root down to a person, including the branch step used to reach them. */
function pathTo(ctx: Team, person: HierarchyPerson): Crumb[] {
  const chain = [...ctx.tree.ancestors(person).filter((row) => ctx.teamIds.has(row.id)), person];
  const crumbs: Crumb[] = [];
  let above: HierarchyPerson | null = ctx.me;
  for (const row of chain) {
    const branch = ctx.tree.branchById.get(row.branchId);
    const entering = branch && isBranchStaff(row) && ctx.tree.groupsByBranch(above);
    if (entering) crumbs.push(branchCrumb(branch));
    // The branch screen already lists the level under its manager.
    if (!(entering && row.orgRole === 'BRANCH_MANAGER' && row.id !== person.id)) crumbs.push(personCrumb(row));
    above = row;
  }
  return crumbs;
}

type Target = { underId?: string; branchId?: string };

async function buildLevel(req: Request, ctx: Team, target: Target) {
  const root: Crumb = { kind: 'root', id: ctx.me?.id ?? null, name: ctx.me?.name ?? '', orgRole: ctx.me?.orgRole };
  let parent = root;
  let breadcrumb: Crumb[] = [root];
  let group = active(ctx.team);
  let head: HierarchyPerson | null = ctx.me;
  let groupByBranch = ctx.tree.groupsByBranch(ctx.me);
  let extraBranches: string[] = [];
  let insideBranch = false;

  const person = target.underId ? requirePerson(ctx, target.underId) : null;
  if (target.branchId) {
    const branch = requireBranch(ctx, target.branchId);
    group = active(inBranch(ctx, branch.id));
    parent = branchCrumb(branch);
    const first = group[0];
    const path = first ? pathTo(ctx, first) : [];
    const index = path.findIndex((crumb) => crumb.kind === 'branch');
    breadcrumb = [root, ...(index >= 0 ? path.slice(0, index) : []), parent];
    groupByBranch = false;
    insideBranch = true;
  } else if (person && person.id !== ctx.me?.id) {
    group = active(underPerson(ctx, person));
    parent = personCrumb(person);
    breadcrumb = [root, ...pathTo(ctx, person)];
    head = person;
    groupByBranch = ctx.tree.groupsByBranch(person);
  }

  if (groupByBranch) {
    // Show empty branches too, so an Area Head sees every branch in the city.
    extraBranches = ctx.activeBranchIds.filter((id) => {
      if (!branchInScope(ctx, ctx.access, id)) return false;
      if (head?.orgRole === 'REGIONAL_HEAD') return ctx.tree.stateOfBranch(id) === ctx.tree.stateOf(head);
      if (head?.orgRole === 'AREA_HEAD') return ctx.tree.cityOfBranch(id) === ctx.tree.cityOf(head);
      return true;
    });
  }

  const level = insideBranch
    ? { people: ctx.tree.branchLevel(group), branches: [] }
    : ctx.tree.nextLevel(group, groupByBranch, extraBranches);
  const figures = await loadFigures(req, ctx.tenantId, group);
  const branches = insideBranch || !groupByBranch ? [] : ctx.tree.branchesOf(group, extraBranches);

  return {
    parent,
    breadcrumb,
    summary: summarize(figures, group),
    /** The next level only: tap one to go deeper. */
    nodes: [
      ...level.people.map((row) => member(ctx, figures, row as Person)),
      ...level.branches.map((row) => branchNode(ctx, figures, row)),
    ],
    /** Every branch below this point. */
    branches: branches.map((row) => branchNode(ctx, figures, row)),
    /** Everyone below this point, at any depth. */
    members: group.map((row) => member(ctx, figures, row)),
    performance: figures.performance,
  };
}

/** Everyone under me (Business Head: all employees). `underId` / `branchId` narrow it to one subtree. */
export async function listTeam(req: Request) {
  const parsed = listQuery.safeParse(req.query);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const query = parsed.data;
  const ctx = await loadTeam(req);

  let rows = ctx.team;
  if (query.underId) {
    const person = requirePerson(ctx, query.underId);
    if (person.id !== ctx.me?.id) rows = underPerson(ctx, person);
  }
  if (query.branchId) {
    const branchId = String(parseObjectId(query.branchId, 'branchId'));
    rows = rows.filter((row) => row.branchId === branchId);
  }
  if (query.orgRole) rows = rows.filter((row) => row.orgRole === query.orgRole);
  if (query.status !== 'ALL') rows = rows.filter((row) => row.status === query.status);
  if (query.search) {
    const q = query.search.toLowerCase();
    rows = rows.filter((row) =>
      [row.name, row.employeeCode, row.phone].some((value) => value.toLowerCase().includes(q)),
    );
  }
  rows = [...rows].sort(byRank);

  const figures = await loadFigures(req, ctx.tenantId, ctx.team);
  return {
    summary: summarize(figures, rows),
    members: rows.map((row) => member(ctx, figures, row)),
    performance: figures.performance,
  };
}

/** Drill-down entry point for the signed-in manager. */
export async function getTeamHierarchy(req: Request) {
  return buildLevel(req, await loadTeam(req), {});
}

/** Everyone under one person. */
export async function getTeamUnder(req: Request) {
  return buildLevel(req, await loadTeam(req), { underId: req.params.id });
}

/** Everyone in one branch. */
export async function getTeamBranch(req: Request) {
  return buildLevel(req, await loadTeam(req), { branchId: req.params.id });
}

/** Every branch I cover, with head count and today's figures. */
export async function listTeamBranches(req: Request) {
  const ctx = await loadTeam(req);
  const group = active(ctx.team);
  const figures = await loadFigures(req, ctx.tenantId, group);
  const extra = ctx.activeBranchIds.filter((id) => branchInScope(ctx, ctx.access, id));
  const branches = ctx.tree.branchesOf(group, extra).map((row) => branchNode(ctx, figures, row));
  return { total: branches.length, branches, performance: figures.performance };
}

/** One person under me: profile, reporting line, login state, recent attendance, leaves and (optionally) figures. */
export async function getTeamMember(req: Request) {
  await assertEmployeeInAccess(req, req.params.id);
  const ctx = await loadTeam(req);
  const self = requirePerson(ctx, req.params.id);
  const { tenantId } = ctx;
  const employeeId = parseObjectId(req.params.id, 'employeeId');
  const employee = await EmployeeModel.findOne({ _id: employeeId, tenantId }).lean().exec();
  if (!employee) throw new ApiException(404, 'hrm.employee_not_found');

  const performance = canSeePerformance(req);
  const since = new Date(Date.now() - 14 * 86_400_000);
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const [branch, designation, people, login, attendance, leaves, leaveTypes, leadStatus, calls] = await Promise.all([
    BranchModel.findOne({ _id: employee.branchId, tenantId }).select('name code').lean().exec(),
    DesignationModel.findOne({ _id: employee.designationId, tenantId }).select('name').lean().exec(),
    EmployeeModel.find({ tenantId, _id: { $in: [employee.managerId, employee.supervisorId].filter(Boolean) } })
      .select('firstName lastName employeeCode orgRole')
      .lean()
      .exec(),
    UserModel.findOne({ tenantId, employeeId }).select('status lastLoginAt').lean().exec(),
    AttendanceModel.find({ tenantId, employeeId, dateKey: { $gte: dateKey(since) } })
      .sort({ dateKey: -1 })
      .lean()
      .exec(),
    LeaveRequestModel.find({ tenantId, employeeId }).sort({ createdAt: -1 }).limit(10).lean().exec(),
    LeaveTypeModel.find({ tenantId }).select('name').lean().exec(),
    performance
      ? LeadModel.aggregate<{ _id: string; count: number }>([
          { $match: { tenantId, assignedEmployeeId: employeeId } },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ]).exec()
      : Promise.resolve([]),
    performance
      ? CallLogModel.aggregate<{ _id: string; count: number; totalSec: number }>([
          { $match: { tenantId, employeeId, startedAt: { $gte: weekAgo } } },
          { $group: { _id: '$outcome', count: { $sum: 1 }, totalSec: { $sum: '$durationSec' } } },
        ]).exec()
      : Promise.resolve([]),
  ]);

  const person = (id: unknown) => {
    const row = people.find((item) => String(item._id) === String(id));
    return row
      ? {
          id: String(row._id),
          name: fullName(row),
          employeeCode: row.employeeCode,
          orgRole: row.orgRole,
          canOpen: ctx.teamIds.has(String(row._id)),
        }
      : null;
  };
  const leaveTypeName = new Map(leaveTypes.map((row) => [String(row._id), row.name]));
  const level = await buildLevel(req, ctx, { underId: self.id });

  return {
    profile: {
      id: String(employee._id),
      employeeCode: employee.employeeCode,
      name: fullName(employee),
      email: employee.email,
      phone: employee.phone ?? '',
      orgRole: employee.orgRole,
      employmentType: employee.employmentType ?? 'INTERNAL',
      designation: designation?.name ?? '',
      branch: branch ? { id: String(branch._id), name: branch.name, code: branch.code } : null,
      status: employee.status,
      joiningDate: employee.joiningDate,
      manager: person(employee.managerId),
      supervisor: person(employee.supervisorId),
    },
    login: login
      ? { status: login.status, lastLoginAt: login.lastLoginAt ?? null }
      : { status: 'NONE', lastLoginAt: null },
    attendance: attendance.map((row) => ({
      date: row.dateKey,
      clockInAt: row.clockInAt,
      clockOutAt: row.clockOutAt ?? null,
    })),
    leaves: leaves.map((row) => ({
      id: String(row._id),
      type: leaveTypeName.get(String(row.leaveTypeId)) ?? '',
      startDate: row.startDate,
      endDate: row.endDate,
      status: row.status,
      reason: row.reason,
    })),
    performance: performance
      ? {
          leadsByStatus: Object.fromEntries(leadStatus.map((row) => [row._id, row.count])),
          calls7d: Object.fromEntries(calls.map((row) => [row._id, { count: row.count, totalSec: row.totalSec }])),
        }
      : null,
    underCount: level.summary.total,
    canDrill: level.summary.total > 0,
    team: level,
  };
}
