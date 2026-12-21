import type { Request } from 'express';
import { z } from 'zod';
import { writeAudit } from './audit';
import { hashPassword } from './auth-utils';
import { ApiException } from './http-error';
import { UserModel } from './models';
import { EmployeeModel, HrmRoleModel } from './models-business';
import { parseObjectId, tenantObjectId } from './scope';
import {
  DEFAULT_ORG_ROLE_PERMISSIONS,
  ORG_ROLE_SCOPE,
  PERMISSIONS,
  ROLE_KEYS,
  canAccessAdminPanel,
  effectivePermissions,
  isSuperAdmin,
  normalizeOrgRole,
} from './shared';

const ALL_PERMISSIONS = new Set<string>(Object.values(PERMISSIONS));

const permissionList = z.array(z.string()).max(100);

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
};

type EmployeeRow = { _id: unknown; employeeCode: string; orgRole: string };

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
          ? [...DEFAULT_ORG_ROLE_PERMISSIONS[orgRole]]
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