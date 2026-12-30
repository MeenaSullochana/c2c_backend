import { z } from 'zod';
import type { Request } from 'express';
import mongoose from 'mongoose';
import { writeAudit } from './audit';
import { ApiException } from './http-error';
import { UserModel } from './models';
import { BranchModel, EmployeeModel, HrmRoleModel } from './models-business';
import { parseObjectId, tenantObjectId } from './scope';
import {
  PERMISSIONS,
  ORG_ROLES,
  ROLE_EMPLOYMENT_TYPES,
  allowedRoleEmploymentTypes,
  defaultPermissionsFor,
  isSuperAdmin,
  normalizeOrgRole,
  type OrgRole,
  type RoleEmploymentType,
} from './shared';

const allowedPermissions = new Set<string>(Object.values(PERMISSIONS));

const roleBody = z.object({
  name: z.string().trim().min(2).max(80),
  key: z.string().trim().min(2).max(40).optional(),
  description: z.string().trim().max(200).optional(),
  minAge: z.coerce.number().int().min(16).max(80).optional().default(18),
  orgRole: z.enum(ORG_ROLES as unknown as [string, ...string[]]),
  permissions: z.array(z.string()).max(300).default([]),
  employmentType: z.enum(ROLE_EMPLOYMENT_TYPES).optional(),
  branchIds: z.array(z.string().min(1)).max(500).optional().default([]),
});

/** What the signed-in user may put into a role: Superadmin anything, others only what they hold. */
function grantableFor(req: Request): Set<string> {
  const auth = req.authUser!;
  return isSuperAdmin(auth.roleKeys) ? allowedPermissions : new Set(auth.permissions);
}

function cleanPermissions(req: Request, input: string[], current: readonly string[] = []): string[] {
  const requested = [...new Set(input)];
  if (requested.some((item) => !allowedPermissions.has(item))) {
    throw new ApiException(400, 'validation.failed');
  }
  const grantable = grantableFor(req);
  const existing = new Set(current);
  if (requested.some((item) => !grantable.has(item) && !existing.has(item))) {
    throw new ApiException(403, 'access.cannot_grant');
  }
  // Keep anything in the role that the actor is not allowed to touch.
  const untouchable = current.filter((item) => !grantable.has(item));
  return [...new Set([...requested.filter((item) => grantable.has(item)), ...untouchable])];
}

async function resolveBranchIds(tenantId: mongoose.Types.ObjectId, ids: string[]) {
  if (ids.length === 0) return [];
  const objectIds = [...new Set(ids)].map((id) => parseObjectId(id, 'branchId'));
  const found = await BranchModel.countDocuments({ tenantId, _id: { $in: objectIds } }).exec();
  if (found !== objectIds.length) {
    throw new ApiException(400, 'hrm.role_branch_invalid');
  }
  return objectIds;
}

export async function listRoles(req: Request) {
  const tenantId = tenantObjectId(req);
  const rows = await HrmRoleModel.find({ tenantId }).lean().exec();
  const counts = await EmployeeModel.aggregate<{ _id: mongoose.Types.ObjectId; count: number }>([
    { $match: { tenantId, roleId: { $in: rows.map((row) => row._id) } } },
    { $group: { _id: '$roleId', count: { $sum: 1 } } },
  ]).exec();
  const countByRole = new Map(counts.map((row) => [String(row._id), row.count]));
  const order = new Map(ORG_ROLES.map((role, index) => [role, index]));
  rows.sort((a, b) => {
    const ai = order.get(a.orgRole as (typeof ORG_ROLES)[number]) ?? 999;
    const bi = order.get(b.orgRole as (typeof ORG_ROLES)[number]) ?? 999;
    if (ai !== bi) return ai - bi;
    return String(a.name).localeCompare(String(b.name));
  });
  return rows.map((row) => serializeRole(row, countByRole.get(String(row._id)) ?? 0));
}

export async function createRole(req: Request) {
  const parsed = roleBody.safeParse(req.body);
  if (!parsed.success) {
    throw new ApiException(400, 'validation.failed');
  }
  const normalized = normalizeOrgRole(parsed.data.orgRole);
  if (!normalized) {
    throw new ApiException(400, 'validation.failed');
  }
  const tenantId = tenantObjectId(req);
  const employmentType = parsed.data.employmentType ?? allowedRoleEmploymentTypes(normalized)[0];
  assertEmploymentType(normalized, employmentType);
  let permissions = cleanPermissions(req, parsed.data.permissions);
  if (permissions.length === 0) {
    permissions = cleanPermissions(
      req,
      defaultPermissionsFor(normalized, employmentType === 'CONTRACT' ? 'CONTRACT' : 'INTERNAL'),
    );
  }
  const branchIds = await resolveBranchIds(tenantId, parsed.data.branchIds);
  try {
    const row = await HrmRoleModel.create({
      tenantId,
      name: parsed.data.name,
      key: slugKey(parsed.data.key || parsed.data.name),
      description: parsed.data.description ?? '',
      minAge: parsed.data.minAge,
      orgRole: normalized,
      permissions,
      employmentType,
      branchIds,
    });
    await writeAudit(req, 'role.create', 'role', { roleId: String(row._id), key: row.key });
    return serializeRole(row, 0);
  } catch (error) {
    if (typeof error === 'object' && error && 'code' in error && error.code === 11000) {
      throw new ApiException(409, 'hrm.role_exists');
    }
    throw error;
  }
}

export async function updateRole(req: Request) {
  const parsed = roleBody.partial().safeParse(req.body);
  if (!parsed.success) {
    throw new ApiException(400, 'validation.failed');
  }
  const tenantId = tenantObjectId(req);
  const row = await HrmRoleModel.findOne({
    _id: parseObjectId(req.params.id, 'roleId'),
    tenantId,
  }).exec();
  if (!row) {
    throw new ApiException(404, 'hrm.role_not_found');
  }
  const before = new Set(row.permissions);
  if (parsed.data.name) row.name = parsed.data.name;
  if (parsed.data.key) row.key = slugKey(parsed.data.key);
  if (parsed.data.description !== undefined) row.description = parsed.data.description;
  if (parsed.data.minAge !== undefined) row.minAge = parsed.data.minAge;
  if (parsed.data.orgRole) {
    const inUse = await EmployeeModel.exists({ tenantId, roleId: row._id, orgRole: { $ne: parsed.data.orgRole } });
    if (inUse) throw new ApiException(409, 'hrm.role_in_use');
    row.orgRole = parsed.data.orgRole as OrgRole;
  }
  if (parsed.data.employmentType) {
    if (parsed.data.employmentType !== 'ANY') {
      const mismatch = await EmployeeModel.exists({
        tenantId,
        roleId: row._id,
        employmentType: { $ne: parsed.data.employmentType },
      });
      if (mismatch) throw new ApiException(409, 'hrm.role_in_use');
    }
    row.employmentType = parsed.data.employmentType as RoleEmploymentType;
  }
  if (parsed.data.orgRole || parsed.data.employmentType) {
    assertEmploymentType(row.orgRole, row.employmentType ?? 'ANY');
  }
  if (parsed.data.branchIds) {
    const branchIds = await resolveBranchIds(tenantId, parsed.data.branchIds);
    if (branchIds.length > 0) {
      const outside = await EmployeeModel.exists({
        tenantId,
        roleId: row._id,
        branchId: { $nin: branchIds },
      });
      if (outside) throw new ApiException(409, 'hrm.role_in_use');
    }
    row.branchIds = branchIds;
  }
  if (parsed.data.permissions) {
    row.permissions = cleanPermissions(req, parsed.data.permissions, row.permissions);
  }
  await row.save();

  const after = new Set(row.permissions);
  const added = [...after].filter((item) => !before.has(item));
  const removed = [...before].filter((item) => !after.has(item));
  const affected = await propagateRoleChange(tenantId, row._id, added, removed);

  await writeAudit(req, 'role.update', 'role', {
    roleId: String(row._id),
    added: added.length,
    removed: removed.length,
    affectedUsers: affected,
  });
  return serializeRole(row, await EmployeeModel.countDocuments({ tenantId, roleId: row._id }).exec());
}

export async function deleteRole(req: Request) {
  const tenantId = tenantObjectId(req);
  const row = await HrmRoleModel.findOne({
    _id: parseObjectId(req.params.id, 'roleId'),
    tenantId,
  }).exec();
  if (!row) {
    throw new ApiException(404, 'hrm.role_not_found');
  }
  if (await EmployeeModel.exists({ tenantId, roleId: row._id })) {
    throw new ApiException(409, 'hrm.role_in_use');
  }
  await row.deleteOne();
  await writeAudit(req, 'role.delete', 'role', { roleId: String(row._id), key: row.key });
  return { id: String(row._id), deleted: true };
}

/**
 * Role edits reach the logins of employees holding the role. Only the difference is applied
 * (added keys are granted, removed keys are revoked), so per-person extras stay intact.
 */
async function propagateRoleChange(
  tenantId: mongoose.Types.ObjectId,
  roleId: mongoose.Types.ObjectId,
  added: string[],
  removed: string[],
): Promise<number> {
  if (added.length === 0 && removed.length === 0) return 0;
  const employees = await EmployeeModel.find({ tenantId, roleId }).select('_id').lean().exec();
  if (employees.length === 0) return 0;
  const filter = { tenantId, employeeId: { $in: employees.map((row) => row._id) } };
  if (added.length > 0) {
    await UserModel.updateMany(filter, { $addToSet: { permissions: { $each: added } } }).exec();
  }
  if (removed.length > 0) {
    await UserModel.updateMany(filter, { $pull: { permissions: { $in: removed } } }).exec();
  }
  return UserModel.countDocuments(filter).exec();
}

function serializeRole(
  row: {
    _id: unknown;
    name: string;
    key: string;
    description?: string;
    minAge: number;
    orgRole: string;
    permissions: string[];
    employmentType?: string | null;
    branchIds?: unknown[] | null;
  },
  employeeCount: number,
) {
  return {
    id: String(row._id),
    name: row.name,
    key: row.key,
    description: row.description ?? '',
    minAge: row.minAge,
    orgRole: row.orgRole,
    permissions: row.permissions,
    employmentType: row.employmentType ?? 'ANY',
    branchIds: (row.branchIds ?? []).map((id) => String(id)),
    employeeCount,
  };
}

/** Acquisition roles must be Internal or Contract; Contract exists only for Acquisition. */
function assertEmploymentType(orgRole: string, employmentType: string) {
  if (!allowedRoleEmploymentTypes(orgRole).includes(employmentType as RoleEmploymentType)) {
    throw new ApiException(400, 'hrm.role_employment_invalid');
  }
}

function slugKey(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}
