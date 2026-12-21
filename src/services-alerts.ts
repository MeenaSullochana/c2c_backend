import { z } from 'zod';
import type { Request } from 'express';
import mongoose from 'mongoose';
import { writeAudit } from './audit';
import { ApiException } from './http-error';
import { UserModel } from './models';
import { EmployeeModel } from './models-business';
import { ALERT_AUDIENCES, ALERT_SEVERITIES, AlertModel } from './models-modules';
import { buildEmployeeAccessFilter, parseObjectId, tenantObjectId } from './scope';
import { ORG_ROLES, PERMISSIONS, isSuperAdmin } from './shared';

const createBody = z.object({
  title: z.string().trim().min(2).max(120),
  message: z.string().trim().min(2).max(2000),
  severity: z.enum(ALERT_SEVERITIES).optional().default('INFO'),
  audienceType: z.enum(ALERT_AUDIENCES),
  orgRoles: z.array(z.enum(ORG_ROLES as unknown as [string, ...string[]])).max(10).optional().default([]),
  branchIds: z.array(z.string().min(1)).max(200).optional().default([]),
  employeeIds: z.array(z.string().min(1)).max(1000).optional().default([]),
  expiresAt: z.string().optional(),
});

type AlertRow = {
  _id: unknown;
  title: string;
  message: string;
  severity: string;
  audienceType: string;
  audienceLabel?: string | null;
  recipientEmployeeIds?: unknown[] | null;
  expiresAt?: Date | null;
  createdByName?: string | null;
  createdBy: unknown;
  readBy?: unknown[] | null;
  createdAt?: Date;
};

function serialize(row: AlertRow, userId: string, includeAudience = false) {
  return {
    id: String(row._id),
    title: row.title,
    message: row.message,
    severity: row.severity,
    createdByName: row.createdByName ?? '',
    createdAt: row.createdAt ?? null,
    expiresAt: row.expiresAt ?? null,
    read: (row.readBy ?? []).some((id) => String(id) === userId),
    ...(includeAudience
      ? {
          audienceType: row.audienceType,
          audienceLabel: row.audienceLabel ?? '',
          recipientCount: row.recipientEmployeeIds?.length ?? 0,
          readCount: row.readBy?.length ?? 0,
        }
      : {}),
  };
}

const notExpired = () => ({ $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: new Date() } }] });

/** Alerts addressed to me (Superadmin / users without an employee record see everything). */
export async function listMyAlerts(req: Request) {
  const tenantId = tenantObjectId(req);
  const auth = req.authUser!;
  const filter: Record<string, unknown> = { tenantId, ...notExpired() };
  if (auth.employeeId) {
    filter.$and = [
      notExpired(),
      { $or: [{ audienceType: 'ALL' }, { recipientEmployeeIds: new mongoose.Types.ObjectId(auth.employeeId) }] },
    ];
    delete filter.$or;
  } else if (!isSuperAdmin(auth.roleKeys)) {
    filter.audienceType = 'ALL';
  }
  const rows = await AlertModel.find(filter).sort({ createdAt: -1 }).limit(100).lean().exec();
  const items = rows.map((row) => serialize(row as AlertRow, auth.id));
  return { unread: items.filter((item) => !item.read).length, items };
}

/** Alerts I sent (Superadmin sees all). */
export async function listSentAlerts(req: Request) {
  const tenantId = tenantObjectId(req);
  const auth = req.authUser!;
  const filter: Record<string, unknown> = { tenantId };
  if (!isSuperAdmin(auth.roleKeys)) filter.createdBy = new mongoose.Types.ObjectId(auth.id);
  const rows = await AlertModel.find(filter).sort({ createdAt: -1 }).limit(100).lean().exec();
  return rows.map((row) => serialize(row as AlertRow, auth.id, true));
}

export async function createAlert(req: Request) {
  const parsed = createBody.safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const data = parsed.data;
  const auth = req.authUser!;
  const tenantId = tenantObjectId(req);

  let expiresAt: Date | undefined;
  if (data.expiresAt) {
    expiresAt = new Date(data.expiresAt);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) {
      throw new ApiException(400, 'alert.expiry_invalid');
    }
  }

  let recipients: mongoose.Types.ObjectId[] = [];
  let audienceLabel = 'Everyone';
  if (data.audienceType === 'ALL') {
    // Company-wide broadcast needs its own permission.
    if (!auth.permissions.includes(PERMISSIONS.ALERT_BROADCAST)) {
      throw new ApiException(403, 'alert.broadcast_forbidden');
    }
  } else {
    // Recipients are limited to people inside the sender's own data scope.
    const { filter } = await buildEmployeeAccessFilter(req);
    const scoped: Record<string, unknown> = { ...filter, status: 'ACTIVE' };
    if (data.audienceType === 'BRANCH') {
      if (data.branchIds.length === 0) throw new ApiException(400, 'validation.failed');
      scoped.branchId = scopeBranches(filter, data.branchIds);
      audienceLabel = `${data.branchIds.length} branch${data.branchIds.length === 1 ? '' : 'es'}`;
    } else if (data.audienceType === 'ROLE') {
      if (data.orgRoles.length === 0) throw new ApiException(400, 'validation.failed');
      scoped.orgRole = { $in: data.orgRoles };
      if (data.branchIds.length > 0) scoped.branchId = scopeBranches(filter, data.branchIds);
      audienceLabel = data.orgRoles.join(', ');
    } else {
      if (data.employeeIds.length === 0) throw new ApiException(400, 'validation.failed');
      const ids = data.employeeIds.map((id) => parseObjectId(id, 'employeeId'));
      const allowedId = filter._id as unknown;
      scoped._id = allowedId ? { $and: [allowedId, { $in: ids }] } : { $in: ids };
      audienceLabel = `${data.employeeIds.length} people`;
    }
    const found = await EmployeeModel.find(await flattenScope(scoped)).select('_id').lean().exec();
    recipients = found.map((row) => row._id);
    if (recipients.length === 0) throw new ApiException(400, 'alert.no_recipients');
  }

  const sender = await UserModel.findById(auth.id).select('firstName lastName').lean().exec();
  const row = await AlertModel.create({
    tenantId,
    title: data.title,
    message: data.message,
    severity: data.severity,
    audienceType: data.audienceType,
    audienceLabel,
    recipientEmployeeIds: recipients,
    expiresAt,
    createdBy: new mongoose.Types.ObjectId(auth.id),
    createdByName: sender ? `${sender.firstName} ${sender.lastName}`.trim() : '',
  });
  await writeAudit(req, 'alert.create', 'alert', {
    alertId: String(row._id),
    audience: data.audienceType,
    recipients: recipients.length,
  });
  return serialize(row.toObject() as AlertRow, auth.id, true);
}

export async function markAlertRead(req: Request) {
  const tenantId = tenantObjectId(req);
  const userId = new mongoose.Types.ObjectId(req.authUser!.id);
  const result = await AlertModel.updateOne(
    { _id: parseObjectId(req.params.id, 'alertId'), tenantId },
    { $addToSet: { readBy: userId } },
  ).exec();
  if (result.matchedCount === 0) throw new ApiException(404, 'alert.not_found');
  return { id: req.params.id, read: true };
}

export async function deleteAlert(req: Request) {
  const tenantId = tenantObjectId(req);
  const auth = req.authUser!;
  const row = await AlertModel.findOne({ _id: parseObjectId(req.params.id, 'alertId'), tenantId }).exec();
  if (!row) throw new ApiException(404, 'alert.not_found');
  // Managers may only withdraw their own alerts; Superadmin may withdraw any.
  if (!isSuperAdmin(auth.roleKeys) && String(row.createdBy) !== auth.id) {
    throw new ApiException(403, 'auth.forbidden');
  }
  await row.deleteOne();
  await writeAudit(req, 'alert.delete', 'alert', { alertId: String(row._id) });
  return { id: String(row._id), deleted: true };
}

/** Branches requested for an alert, intersected with the sender's own branch scope when it has one. */
function scopeBranches(scopeFilter: Record<string, unknown>, requested: string[]) {
  const ids = requested.map((id) => parseObjectId(id, 'branchId'));
  const own = scopeFilter.branchId;
  if (!own) return { $in: ids };
  return { $and: [own, { $in: ids }] };
}

/**
 * Mongo cannot nest `$and` inside a field value, so rewrite `{ field: { $and: [a, b] } }`
 * into top-level `$and` conditions.
 */
async function flattenScope(filter: Record<string, unknown>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const and: Record<string, unknown>[] = [];
  for (const [key, value] of Object.entries(filter)) {
    if (value && typeof value === 'object' && '$and' in (value as Record<string, unknown>)) {
      for (const part of (value as { $and: unknown[] }).$and) {
        and.push({ [key]: part });
      }
    } else {
      out[key] = value;
    }
  }
  if (and.length) out.$and = and;
  return out;
}
