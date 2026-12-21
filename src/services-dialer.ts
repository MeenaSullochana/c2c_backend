import { z } from 'zod';
import type { Request } from 'express';
import mongoose from 'mongoose';
import { writeAudit } from './audit';
import { ApiException } from './http-error';
import { EmployeeModel, LeadModel } from './models-business';
import { CALL_OUTCOMES, CallLogModel } from './models-modules';
import {
  applyLeadAccessFilter,
  buildEmployeeAccessFilter,
  parseObjectId,
  resolveLeadAccess,
  tenantObjectId,
} from './scope';

/** Statuses worth calling again: never called, no answer, or a promised follow-up. */
const QUEUE_STATUSES = ['NOT_CALLED', 'CALLED_NOT_CONTACTED', 'RNR', 'CONTACTED_FOLLOWUP'];

const callBody = z.object({
  leadId: z.string().min(1),
  startedAt: z.string().optional(),
  durationSec: z.coerce.number().int().min(0).max(36000).optional().default(0),
  outcome: z.enum(CALL_OUTCOMES),
  notes: z.string().trim().max(500).optional().default(''),
});

/** Employees whose calls I may see (ALL scope = no restriction). */
async function visibleCallerFilter(req: Request): Promise<Record<string, unknown>> {
  const { tenantId, access, filter } = await buildEmployeeAccessFilter(req);
  if (access.scope === 'ALL') return { tenantId };
  const people = await EmployeeModel.find(filter).select('_id').lean().exec();
  return { tenantId, employeeId: { $in: people.map((row) => row._id) } };
}

/** Leads I can call next, due reminders first. */
export async function callQueue(req: Request) {
  const tenantId = tenantObjectId(req);
  const access = await resolveLeadAccess(req);
  const filter = applyLeadAccessFilter({ tenantId, status: { $in: QUEUE_STATUSES } }, access);
  const rows = await LeadModel.find(filter).sort({ reminderAt: 1, createdAt: 1 }).limit(200).lean().exec();
  const now = Date.now();
  const items = rows.map((row) => ({
    id: String(row._id),
    name: row.name,
    phone: row.phone ?? '',
    status: row.status,
    loanType: row.loanType ?? '',
    reminderAt: row.reminderAt ?? null,
    nextFollowUpAt: row.nextFollowUpAt ?? null,
    due: Boolean(row.reminderAt && !row.reminderDone && new Date(row.reminderAt).getTime() <= now),
  }));
  items.sort((a, b) => Number(b.due) - Number(a.due));
  return { total: items.length, due: items.filter((item) => item.due).length, items };
}

/** Records a call placed from the dialer. The telephony provider itself is plugged in later. */
export async function logCall(req: Request) {
  const parsed = callBody.safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const auth = req.authUser!;
  if (!auth.employeeId) throw new ApiException(400, 'dialer.employee_required');
  const tenantId = tenantObjectId(req);
  const access = await resolveLeadAccess(req);
  const lead = await LeadModel.findOne(
    applyLeadAccessFilter({ _id: parseObjectId(parsed.data.leadId, 'leadId'), tenantId }, access),
  ).exec();
  if (!lead) throw new ApiException(404, 'lead.not_found');

  const startedAt = parsed.data.startedAt ? new Date(parsed.data.startedAt) : new Date();
  if (Number.isNaN(startedAt.getTime()) || startedAt.getTime() > Date.now() + 5 * 60_000) {
    throw new ApiException(400, 'dialer.time_invalid');
  }
  const call = await CallLogModel.create({
    tenantId,
    leadId: lead._id,
    employeeId: new mongoose.Types.ObjectId(auth.employeeId),
    branchId: lead.branchId,
    startedAt,
    durationSec: parsed.data.durationSec,
    outcome: parsed.data.outcome,
    notes: parsed.data.notes,
  });

  // A call is a fact: keep the lead's called/connected markers in step (status stays untouched).
  lead.called = true;
  if (!lead.calledAt) lead.calledAt = startedAt;
  if (parsed.data.outcome === 'CONNECTED') lead.connected = true;
  await lead.save();

  await writeAudit(req, 'dialer.call', 'call_log', { callId: String(call._id), outcome: call.outcome });
  return serializeCall(call.toObject(), lead.name);
}

function serializeCall(
  row: {
    _id: unknown;
    leadId: unknown;
    employeeId: unknown;
    startedAt: Date;
    durationSec?: number | null;
    outcome: string;
    notes?: string | null;
  },
  leadName = '',
  employeeName = '',
) {
  return {
    id: String(row._id),
    leadId: String(row.leadId),
    leadName,
    employeeId: String(row.employeeId),
    employeeName,
    startedAt: row.startedAt,
    durationSec: row.durationSec ?? 0,
    outcome: row.outcome,
    notes: row.notes ?? '',
  };
}

function parseRange(req: Request) {
  const to = req.query.to ? new Date(String(req.query.to)) : new Date();
  const from = req.query.from ? new Date(String(req.query.from)) : new Date(to.getTime() - 7 * 86_400_000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
    throw new ApiException(400, 'dialer.range_invalid');
  }
  // Date-only `to` values cover the whole day.
  if (req.query.to && String(req.query.to).length <= 10) to.setUTCHours(23, 59, 59, 999);
  return { from, to };
}

export async function listCalls(req: Request) {
  const base = await visibleCallerFilter(req);
  const { from, to } = parseRange(req);
  const filter: Record<string, unknown> = { ...base, startedAt: { $gte: from, $lte: to } };
  if (req.query.leadId) filter.leadId = parseObjectId(String(req.query.leadId), 'leadId');
  if (req.query.employeeId) {
    const requested = parseObjectId(String(req.query.employeeId), 'employeeId');
    const allowed = base.employeeId as { $in: mongoose.Types.ObjectId[] } | undefined;
    if (allowed && !allowed.$in.some((id) => String(id) === String(requested))) {
      throw new ApiException(403, 'hrm.employee_out_of_scope');
    }
    filter.employeeId = requested;
  }
  const rows = await CallLogModel.find(filter).sort({ startedAt: -1 }).limit(300).lean().exec();
  const [leads, employees] = await Promise.all([
    LeadModel.find({ _id: { $in: rows.map((row) => row.leadId) } }).select('name').lean().exec(),
    EmployeeModel.find({ _id: { $in: rows.map((row) => row.employeeId) } }).select('firstName lastName').lean().exec(),
  ]);
  const leadNames = new Map(leads.map((row) => [String(row._id), row.name]));
  const empNames = new Map(employees.map((row) => [String(row._id), `${row.firstName} ${row.lastName}`.trim()]));
  return rows.map((row) =>
    serializeCall(row, leadNames.get(String(row.leadId)), empNames.get(String(row.employeeId))),
  );
}

/** Per-person call report for a date range (defaults to the last 7 days). */
export async function callReport(req: Request) {
  const base = await visibleCallerFilter(req);
  const { from, to } = parseRange(req);
  const match = { ...base, startedAt: { $gte: from, $lte: to } };

  const [byEmployee, byDay] = await Promise.all([
    CallLogModel.aggregate<{
      _id: mongoose.Types.ObjectId;
      calls: number;
      connected: number;
      totalSec: number;
    }>([
      { $match: match },
      {
        $group: {
          _id: '$employeeId',
          calls: { $sum: 1 },
          connected: { $sum: { $cond: [{ $eq: ['$outcome', 'CONNECTED'] }, 1, 0] } },
          totalSec: { $sum: '$durationSec' },
        },
      },
      { $sort: { calls: -1 } },
    ]).exec(),
    CallLogModel.aggregate<{ _id: string; calls: number; connected: number }>([
      { $match: match },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$startedAt' } },
          calls: { $sum: 1 },
          connected: { $sum: { $cond: [{ $eq: ['$outcome', 'CONNECTED'] }, 1, 0] } },
        },
      },
      { $sort: { _id: 1 } },
    ]).exec(),
  ]);

  const employees = await EmployeeModel.find({ _id: { $in: byEmployee.map((row) => row._id) } })
    .select('firstName lastName employeeCode')
    .lean()
    .exec();
  const people = new Map(employees.map((row) => [String(row._id), row]));
  const rows = byEmployee.map((row) => {
    const person = people.get(String(row._id));
    return {
      employeeId: String(row._id),
      name: person ? `${person.firstName} ${person.lastName}`.trim() : '',
      employeeCode: person?.employeeCode ?? '',
      calls: row.calls,
      connected: row.connected,
      connectRate: row.calls ? Math.round((row.connected / row.calls) * 100) : 0,
      totalSec: row.totalSec,
      avgSec: row.connected ? Math.round(row.totalSec / row.connected) : 0,
    };
  });
  const totals = rows.reduce(
    (sum, row) => ({
      calls: sum.calls + row.calls,
      connected: sum.connected + row.connected,
      totalSec: sum.totalSec + row.totalSec,
    }),
    { calls: 0, connected: 0, totalSec: 0 },
  );
  return {
    from,
    to,
    totals: { ...totals, connectRate: totals.calls ? Math.round((totals.connected / totals.calls) * 100) : 0 },
    byEmployee: rows,
    byDay: byDay.map((row) => ({ date: row._id, calls: row.calls, connected: row.connected })),
  };
}
