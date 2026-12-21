import type { Request } from 'express';
import { z } from 'zod';
import { writeAudit } from './audit';
import { hashPassword } from './auth-utils';
import { ApiException } from './http-error';
import { RefreshTokenModel, UserModel } from './models';
import { BranchModel, EmployeeModel, HrmRoleModel, LeadModel } from './models-business';
import {
  applyLeadAccessFilter,
  buildEmployeeAccessFilter,
  parseObjectId,
  resolveLeadAccess,
  tenantObjectId,
} from './scope';
import {
  defaultPermissionsFor,
  ORG_ROLE_SCOPE,
  PERMISSIONS,
  ROLE_KEYS,
  canAccessAdminPanel,
  effectivePermissions,
  isSuperAdmin,
  normalizeOrgRole,
} from './shared';

const ALL_PERMISSIONS = new Set<string>(Object.values(PERMISSIONS));

const permissionList = z.array(z.string()).max(300);

/** What the signed-in user is allowed to hand out. Superadmin can grant everything. */
function grantableFor(req: Request): Set<string> {
  const auth = req.authUser!;
  return isSuperAdmin(auth.roleKeys) ? ALL_PERMISSIONS : new Set(auth.permissions);
}

function cleanPermissions(input: string[]): string[] {
  const unknown = input.find((item) => !ALL_PERMISSIONS.has(item));
  if (unknown) throw new ApiException(400, 'validation.failed');
  return [...new Set(input)];
}

type UserRow = {
  _id: unknown;
  email: string;
  firstName: string;
  lastName: string;
  status: string;
  roleKeys: string[];
  permissions: string[];
  employeeId?: unknown;
  lastLoginAt?: Date | null;
};

type EmployeeRow = { _id: unknown; employeeCode: string; orgRole: string; employmentType?: string };

function serializeUser(user: UserRow, employee?: EmployeeRow) {
  const permissions = effectivePermissions(user);
  return {
    id: String(user._id),
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    status: user.status,
    isSuperAdmin: isSuperAdmin(user.roleKeys),
    employeeCode: employee?.employeeCode ?? '',
    orgRole: employee?.orgRole ?? '',
    employmentType: employee?.employmentType ?? '',
    lastLoginAt: user.lastLoginAt ?? null,
    permissions,
    adminPanelAccess: canAccessAdminPanel({ roleKeys: user.roleKeys, permissions }),
  };
}

export async function getAccessOverview(req: Request) {
  const tenantId = tenantObjectId(req);
  const [users, employees] = await Promise.all([
    UserModel.find({ tenantId }).sort({ firstName: 1 }).lean().exec(),
    EmployeeModel.find({ tenantId, status: 'ACTIVE' }).lean().exec(),
  ]);
  const employeeMap = new Map(employees.map((row) => [String(row._id), row]));
  const withLogin = new Set(users.map((row) => (row.employeeId ? String(row.employeeId) : '')));

  const rows = users
    .map((user) =>
      serializeUser(
        user,
        user.employeeId ? (employeeMap.get(String(user.employeeId)) as EmployeeRow | undefined) : undefined,
      ),
    )
    .sort((a, b) => Number(b.isSuperAdmin) - Number(a.isSuperAdmin));

  return {
    users: rows,
    employeesWithoutLogin: employees
      .filter((row) => !withLogin.has(String(row._id)))
      .map((row) => ({
        id: String(row._id),
        employeeCode: row.employeeCode,
        name: `${row.firstName} ${row.lastName}`.trim(),
        email: row.email,
        orgRole: row.orgRole,
      })),
    grantable: [...grantableFor(req)],
  };
}

/**
 * Replace a user's permissions. Rules:
 * - Superadmin accounts are locked (they always hold every permission).
 * - You cannot edit your own permissions.
 * - Anyone but Superadmin can only grant permissions they hold themselves, and cannot strip
 *   permissions they do not hold.
 */
export async function updateUserPermissions(req: Request) {
  const parsed = z.object({ permissions: permissionList }).safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const requested = cleanPermissions(parsed.data.permissions);

  const target = await UserModel.findOne({
    _id: parseObjectId(req.params.id, 'userId'),
    tenantId: tenantObjectId(req),
  }).exec();
  if (!target) throw new ApiException(404, 'access.user_not_found');
  if (isSuperAdmin(target.roleKeys)) throw new ApiException(400, 'access.superadmin_locked');
  if (String(target._id) === req.authUser!.id) throw new ApiException(400, 'access.cannot_edit_self');

  const grantable = grantableFor(req);
  const current = new Set(target.permissions);
  if (requested.some((item) => !grantable.has(item) && !current.has(item))) {
    throw new ApiException(403, 'access.cannot_grant');
  }
  // Keep anything the actor is not allowed to touch.
  const untouchable = target.permissions.filter((item) => !grantable.has(item));
  target.permissions = [...new Set([...requested.filter((item) => grantable.has(item)), ...untouchable])];
  await target.save();

  await writeAudit(req, 'access.permissions_update', 'user', {
    userId: String(target._id),
    count: target.permissions.length,
  });

  const employee = target.employeeId
    ? await EmployeeModel.findById(target.employeeId).lean().exec()
    : null;
  return serializeUser(target, employee ? (employee as unknown as EmployeeRow) : undefined);
}

/** Creates a login for an existing employee (employees are created without one). */
export async function createLoginForEmployee(req: Request) {
  const parsed = z
    .object({
      employeeId: z.string().min(1),
      password: z.string().min(8).max(72),
      permissions: permissionList.optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');

  const tenantId = tenantObjectId(req);
  const employee = await EmployeeModel.findOne({
    _id: parseObjectId(parsed.data.employeeId, 'employeeId'),
    tenantId,
    status: 'ACTIVE',
  }).exec();
  if (!employee) throw new ApiException(404, 'hrm.employee_not_found');

  if (await UserModel.exists({ tenantId, employeeId: employee._id })) {
    throw new ApiException(409, 'access.login_exists');
  }
  const email = employee.email.toLowerCase();
  if (await UserModel.exists({ tenantId, email })) {
    throw new ApiException(409, 'auth.email_taken');
  }

  const orgRole = normalizeOrgRole(employee.orgRole);
  let permissions: string[];
  if (parsed.data.permissions) {
    permissions = cleanPermissions(parsed.data.permissions);
  } else {
    const role = employee.roleId ? await HrmRoleModel.findById(employee.roleId).lean().exec() : null;
    permissions =
      role && role.permissions.length > 0
        ? [...role.permissions]
        : orgRole
          ? defaultPermissionsFor(orgRole, employee.employmentType === 'CONTRACT' ? 'CONTRACT' : 'INTERNAL')
          : [];
  }
  const grantable = grantableFor(req);
  if (permissions.some((item) => !grantable.has(item))) {
    throw new ApiException(403, 'access.cannot_grant');
  }

  const user = await UserModel.create({
    tenantId,
    email,
    firstName: employee.firstName,
    lastName: employee.lastName,
    roleKeys: [ROLE_KEYS.TENANT_MEMBER],
    permissions,
    accessScope: orgRole ? ORG_ROLE_SCOPE[orgRole] : 'SELF',
    employeeId: employee._id,
    status: 'ACTIVE',
    locale: 'en',
    passwordHash: await hashPassword(parsed.data.password),
  });

  await writeAudit(req, 'access.login_create', 'user', {
    userId: String(user._id),
    employeeId: String(employee._id),
  });
  return serializeUser(user, {
    _id: employee._id,
    employeeCode: employee.employeeCode,
    orgRole: employee.orgRole,
  });
}
/** Reset a person's password and sign them out everywhere. Not for Superadmin accounts or yourself. */
export async function resetUserPassword(req: Request) {
  const parsed = z.object({ password: z.string().min(8).max(72) }).safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const target = await UserModel.findOne({
    _id: parseObjectId(req.params.id, 'userId'),
    tenantId: tenantObjectId(req),
  }).exec();
  if (!target) throw new ApiException(404, 'access.user_not_found');
  if (isSuperAdmin(target.roleKeys)) throw new ApiException(400, 'access.superadmin_locked');
  if (String(target._id) === req.authUser!.id) throw new ApiException(400, 'access.cannot_edit_self');

  target.passwordHash = await hashPassword(parsed.data.password);
  await target.save();
  await RefreshTokenModel.updateMany(
    { userId: target._id, revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date() } },
  ).exec();
  await writeAudit(req, 'access.password_reset', 'user', { userId: String(target._id) });
  return { id: String(target._id), reset: true };
}

/** Enable or disable a login without deleting it. */
export async function setUserStatus(req: Request) {
  const parsed = z.object({ status: z.enum(['ACTIVE', 'DEACTIVATED']) }).safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const target = await UserModel.findOne({
    _id: parseObjectId(req.params.id, 'userId'),
    tenantId: tenantObjectId(req),
  }).exec();
  if (!target) throw new ApiException(404, 'access.user_not_found');
  if (isSuperAdmin(target.roleKeys)) throw new ApiException(400, 'access.superadmin_locked');
  if (String(target._id) === req.authUser!.id) throw new ApiException(400, 'access.cannot_edit_self');

  target.status = parsed.data.status;
  await target.save();
  if (parsed.data.status !== 'ACTIVE') {
    await RefreshTokenModel.updateMany(
      { userId: target._id, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } },
    ).exec();
  }
  await writeAudit(req, 'access.status_update', 'user', { userId: String(target._id), status: parsed.data.status });
  const employee = target.employeeId ? await EmployeeModel.findById(target.employeeId).lean().exec() : null;
  return serializeUser(target, employee ? (employee as unknown as EmployeeRow) : undefined);
}

/**
 * "Preview access": what this person would see after signing in, computed from their stored
 * permissions and hierarchy, without logging in as them.
 */
export async function previewUserAccess(req: Request) {
  const tenantId = tenantObjectId(req);
  const target = await UserModel.findOne({
    _id: parseObjectId(req.params.id, 'userId'),
    tenantId,
  }).lean().exec();
  if (!target) throw new ApiException(404, 'access.user_not_found');
  return summarizeAccess(target, tenantId);
}

/** Bootstrap for the mobile app: the signed-in user's own modules, scope and capabilities. */
export async function appBootstrap(req: Request) {
  const tenantId = tenantObjectId(req);
  const me = await UserModel.findOne({ _id: parseObjectId(req.authUser!.id, 'userId'), tenantId }).lean().exec();
  if (!me) throw new ApiException(404, 'access.user_not_found');
  const summary = await summarizeAccess(me, tenantId);
  return {
    user: { id: summary.user.id, name: `${summary.user.firstName} ${summary.user.lastName}`.trim() },
    employeeCode: summary.user.employeeCode,
    orgRole: summary.orgRole,
    employmentType: summary.user.employmentType,
    branch: summary.branch,
    scope: summary.scope,
    modules: summary.appModules,
    permissions: summary.user.permissions,
    capabilities: summary.capabilities,
  };
}

async function summarizeAccess(
  target: {
    _id: unknown;
    email: string;
    firstName: string;
    lastName: string;
    status: string;
    roleKeys: string[];
    permissions: string[];
    employeeId?: unknown;
    lastLoginAt?: Date | null;
    accessScope?: string | null;
  },
  tenantId: ReturnType<typeof tenantObjectId>,
) {
  const employee = target.employeeId ? await EmployeeModel.findById(target.employeeId).lean().exec() : null;
  const branch = employee ? await BranchModel.findById(employee.branchId).lean().exec() : null;
  const permissions = effectivePermissions(target);
  const orgRole = normalizeOrgRole(employee?.orgRole);

  // Run the real scope code against a request that looks like this user's.
  const asTarget = {
    authUser: {
      id: String(target._id),
      tenantId: String(tenantId),
      email: target.email,
      roleKeys: target.roleKeys,
      permissions,
      accessScope: target.accessScope ?? (isSuperAdmin(target.roleKeys) ? 'ALL' : 'SELF'),
      employeeId: target.employeeId ? String(target.employeeId) : undefined,
    },
  } as unknown as Request;
  const access = await resolveLeadAccess(asTarget);
  const { filter } = await buildEmployeeAccessFilter(asTarget);
  const [visibleEmployees, visibleLeads, ownLeads] = await Promise.all([
    EmployeeModel.countDocuments(filter).exec(),
    LeadModel.countDocuments(applyLeadAccessFilter({ tenantId }, access)).exec(),
    target.employeeId
      ? LeadModel.countDocuments({ tenantId, assignedEmployeeId: target.employeeId }).exec()
      : Promise.resolve(0),
  ]);

  const prefix = 'app.module.';
  return {
    user: serializeUser(target as unknown as UserRow, employee ? (employee as unknown as EmployeeRow) : undefined),
    scope: access.scope,
    orgRole: orgRole ?? '',
    branch: branch ? { id: String(branch._id), name: branch.name } : null,
    appAccess: permissions.includes(PERMISSIONS.APP_ACCESS) || Boolean(orgRole),
    appModules: (Object.values(PERMISSIONS) as string[])
      .filter((key) => key.startsWith(prefix) && permissions.includes(key))
      .map((key) => key.slice(prefix.length)),
    adminPanelAccess: canAccessAdminPanel({ roleKeys: target.roleKeys, permissions }),
    visibleEmployees,
    visibleLeads,
    ownLeads,
    capabilities: {
      changeLeadStatus: permissions.includes(PERMISSIONS.LEAD_STATUS_UPDATE),
      assignLeads: permissions.includes(PERMISSIONS.LEAD_ASSIGN),
      approveLeave: permissions.includes(PERMISSIONS.HRM_LEAVE_APPROVE),
      viewPayslips: permissions.includes(PERMISSIONS.HRM_PAYSLIP_VIEW),
      manageCompanies:
        permissions.includes(PERMISSIONS.COMPANY_IMPORT) || permissions.includes(PERMISSIONS.COMPANY_CREATE),
    },
  };
}
