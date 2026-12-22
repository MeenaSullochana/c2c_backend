import type { Request } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiException } from './http-error';
import { UserModel } from './models';
import {
  AttendanceModel,
  BranchModel,
  DesignationModel,
  EmployeeModel,
  LeadModel,
  LeaveRequestModel,
  LeaveTypeModel,
} from './models-business';
import { CallLogModel } from './models-modules';
import { assertEmployeeInAccess, buildEmployeeAccessFilter, dateKey, parseObjectId } from './scope';
import { ORG_ROLES, PERMISSIONS } from './shared';
const listQuery = z.object({
  branchId: z.string().min(1).optional(),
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

/** Everyone inside my data scope (Business Head: all employees), without myself. */
export async function listTeam(req: Request) {
  const parsed = listQuery.safeParse(req.query);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const query = parsed.data;
  const { tenantId, filter } = await buildEmployeeAccessFilter(req);
  const myEmployeeId = req.authUser!.employeeId ?? '';

  const and: Record<string, unknown>[] = [filter];
  if (query.branchId) and.push({ branchId: parseObjectId(query.branchId, 'branchId') });
  if (query.orgRole) and.push({ orgRole: query.orgRole });
  if (query.status !== 'ALL') and.push({ status: query.status });
  if (query.search) {
    const pattern = new RegExp(query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    and.push({ $or: [{ firstName: pattern }, { lastName: pattern }, { employeeCode: pattern }, { phone: pattern }] });
  }
  const employees = (
    await EmployeeModel.find({ $and: and }).sort({ orgRole: 1, firstName: 1 }).limit(1000).lean().exec()
  ).filter((row) => String(row._id) !== myEmployeeId);
  const ids = employees.map((row) => row._id);

  const today = dateKey();
  const performance = canSeePerformance(req);
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const [branches, designations, attendance, leaves, pendingLeaves, leadCounts, callCounts] = await Promise.all([
    BranchModel.find({ tenantId }).select('name code').lean().exec(),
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

  const branchName = new Map(branches.map((row) => [String(row._id), row.name]));
  const designationName = new Map(designations.map((row) => [String(row._id), row.name]));
  const attendanceBy = new Map(attendance.map((row) => [String(row.employeeId), row]));
  const onLeave = new Set(leaves.map((row) => String(row.employeeId)));
  const pendingBy = new Map(pendingLeaves.map((row) => [String(row._id), row.count]));
  const leadsBy = new Map(leadCounts.map((row) => [String(row._id), row.count]));
  const callsBy = new Map(callCounts.map((row) => [String(row._id), row]));

  const members = employees.map((row) => {
    const id = String(row._id);
    const record = attendanceBy.get(id);
    const today_ = onLeave.has(id)
      ? 'ON_LEAVE'
      : record
        ? record.clockOutAt
          ? 'CLOCKED_OUT'
          : 'CLOCKED_IN'
        : 'NOT_MARKED';
    return {
      id,
      employeeCode: row.employeeCode,
      name: fullName(row),
      orgRole: row.orgRole,
      employmentType: row.employmentType ?? 'INTERNAL',
      designation: designationName.get(String(row.designationId)) ?? '',
      branchId: String(row.branchId),
      branchName: branchName.get(String(row.branchId)) ?? '',
      phone: row.phone ?? '',
      email: row.email,
      status: row.status,
      today: today_,
      pendingLeaves: pendingBy.get(id) ?? 0,
      ...(performance
        ? {
            assignedLeads: leadsBy.get(id) ?? 0,
            calls7d: callsBy.get(id)?.calls ?? 0,
            connected7d: callsBy.get(id)?.connected ?? 0,
          }
        : {}),
    };
  });

  const byRole: Record<string, number> = {};
  for (const member of members) byRole[member.orgRole] = (byRole[member.orgRole] ?? 0) + 1;
  const summary = {
    total: members.length,
    byRole,
    clockedIn: members.filter((member) => member.today === 'CLOCKED_IN' || member.today === 'CLOCKED_OUT').length,
    onLeave: members.filter((member) => member.today === 'ON_LEAVE').length,
    notMarked: members.filter((member) => member.today === 'NOT_MARKED').length,
    pendingLeaves: members.reduce((sum, member) => sum + member.pendingLeaves, 0),
  };
  return { summary, members, performance };
}

/** One person under me: profile, reporting line, login state, recent attendance, leaves and (optionally) figures. */
export async function getTeamMember(req: Request) {
  await assertEmployeeInAccess(req, req.params.id);
  const tenantId = (await buildEmployeeAccessFilter(req)).tenantId;
  const employeeId = parseObjectId(req.params.id, 'employeeId');
  const employee = await EmployeeModel.findOne({ _id: employeeId, tenantId }).lean().exec();
  if (!employee) throw new ApiException(404, 'hrm.employee_not_found');

  const performance = canSeePerformance(req);
  const since = new Date(Date.now() - 14 * 86_400_000);
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const [branch, designation, people, login, attendance, leaves, leaveTypes, leadStatus, calls] = await Promise.all([
    BranchModel.findById(employee.branchId).select('name code').lean().exec(),
    DesignationModel.findById(employee.designationId).select('name').lean().exec(),
    EmployeeModel.find({ _id: { $in: [employee.managerId, employee.supervisorId].filter(Boolean) } })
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
    return row ? { id: String(row._id), name: fullName(row), employeeCode: row.employeeCode, orgRole: row.orgRole } : null;
  };
  const leaveTypeName = new Map(leaveTypes.map((row) => [String(row._id), row.name]));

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
  };
}
