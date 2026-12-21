import { z } from 'zod';
import type { Request } from 'express';
import mongoose from 'mongoose';
import { randomBytes } from 'node:crypto';
import { writeAudit } from './audit';
import { ApiException } from './http-error';
import { EmployeeModel, LeadModel } from './models-business';
import { LoanFormModel } from './models-modules';
import {
  applyLeadAccessFilter,
  buildEmployeeAccessFilter,
  parseObjectId,
  resolveLeadAccess,
  tenantObjectId,
} from './scope';
import { LOAN_TYPES, isSuperAdmin } from './shared';

const formBody = z.object({
  leadId: z.string().min(1).optional().nullable(),
  ownerEmployeeId: z.string().min(1).optional(),
  applicantName: z.string().trim().min(2).max(120),
  phone: z.string().trim().max(30).optional().default(''),
  email: z.union([z.string().trim().email().max(255), z.literal('')]).optional().default(''),
  city: z.string().trim().max(80).optional().default(''),
  companyName: z.string().trim().max(160).optional().default(''),
  companyCategory: z.string().trim().max(80).optional().default(''),
  monthlyIncome: z.coerce.number().min(0).max(1e9).optional().default(0),
  loanType: z.enum(LOAN_TYPES as unknown as [string, ...string[]]).optional().default('PL'),
  bankName: z.string().trim().max(120).optional().default(''),
  amount: z.coerce.number().min(1).max(1e10),
  tenureMonths: z.coerce.number().int().min(1).max(480),
  notes: z.string().trim().max(1000).optional().default(''),
});

type FormRow = {
  _id: unknown;
  formNo: string;
  leadId?: unknown;
  ownerEmployeeId: unknown;
  branchId: unknown;
  applicantName: string;
  phone?: string | null;
  email?: string | null;
  city?: string | null;
  companyName?: string | null;
  companyCategory?: string | null;
  monthlyIncome?: number | null;
  loanType?: string | null;
  bankName?: string | null;
  amount: number;
  tenureMonths: number;
  notes?: string | null;
  status: string;
  submittedAt?: Date | null;
  decidedAt?: Date | null;
  decisionRemarks?: string | null;
  createdAt?: Date;
};

function serialize(row: FormRow, owner?: { name: string; employeeCode: string }) {
  return {
    id: String(row._id),
    formNo: row.formNo,
    leadId: row.leadId ? String(row.leadId) : null,
    ownerEmployeeId: String(row.ownerEmployeeId),
    ownerName: owner?.name ?? '',
    ownerCode: owner?.employeeCode ?? '',
    branchId: String(row.branchId),
    applicantName: row.applicantName,
    phone: row.phone ?? '',
    email: row.email ?? '',
    city: row.city ?? '',
    companyName: row.companyName ?? '',
    companyCategory: row.companyCategory ?? '',
    monthlyIncome: row.monthlyIncome ?? 0,
    loanType: row.loanType ?? 'PL',
    bankName: row.bankName ?? '',
    amount: row.amount,
    tenureMonths: row.tenureMonths,
    notes: row.notes ?? '',
    status: row.status,
    submittedAt: row.submittedAt ?? null,
    decidedAt: row.decidedAt ?? null,
    decisionRemarks: row.decisionRemarks ?? '',
    createdAt: row.createdAt ?? null,
  };
}

/** Forms of people inside my data scope (ALL scope = everyone in the tenant). */
async function visibleFilter(req: Request): Promise<Record<string, unknown>> {
  const { tenantId, access, filter } = await buildEmployeeAccessFilter(req);
  if (access.scope === 'ALL') return { tenantId };
  const people = await EmployeeModel.find(filter).select('_id').lean().exec();
  return { tenantId, ownerEmployeeId: { $in: people.map((row) => row._id) } };
}

async function loadVisible(req: Request): Promise<InstanceType<typeof LoanFormModel>> {
  const base = await visibleFilter(req);
  const row = await LoanFormModel.findOne({ ...base, _id: parseObjectId(req.params.id, 'loanFormId') }).exec();
  if (!row) throw new ApiException(404, 'loanform.not_found');
  return row;
}

async function withOwners(rows: FormRow[], tenantId: mongoose.Types.ObjectId) {
  const owners = await EmployeeModel.find({ tenantId, _id: { $in: rows.map((row) => row.ownerEmployeeId) } })
    .select('firstName lastName employeeCode')
    .lean()
    .exec();
  const map = new Map(
    owners.map((row) => [String(row._id), { name: `${row.firstName} ${row.lastName}`.trim(), employeeCode: row.employeeCode }]),
  );
  return rows.map((row) => serialize(row, map.get(String(row.ownerEmployeeId))));
}

const isOwner = (req: Request, row: { ownerEmployeeId: unknown }) =>
  Boolean(req.authUser!.employeeId) && String(row.ownerEmployeeId) === req.authUser!.employeeId;

export async function listLoanForms(req: Request) {
  const base = await visibleFilter(req);
  if (req.query.status) base.status = String(req.query.status);
  const rows = await LoanFormModel.find(base).sort({ createdAt: -1 }).limit(300).lean().exec();
  return withOwners(rows as FormRow[], base.tenantId as mongoose.Types.ObjectId);
}

export async function getLoanForm(req: Request) {
  const row = await loadVisible(req);
  const [item] = await withOwners([row.toObject() as FormRow], row.tenantId);
  return item;
}

async function resolveOwner(req: Request, requestedOwner?: string) {
  const auth = req.authUser!;
  const tenantId = tenantObjectId(req);
  const ownerId = auth.employeeId ?? (isSuperAdmin(auth.roleKeys) ? requestedOwner : undefined);
  if (!ownerId) throw new ApiException(400, 'loanform.owner_required');
  const employee = await EmployeeModel.findOne({
    _id: parseObjectId(ownerId, 'ownerEmployeeId'),
    tenantId,
    status: 'ACTIVE',
  }).exec();
  if (!employee) throw new ApiException(404, 'hrm.employee_not_found');
  return employee;
}

async function assertLeadVisible(req: Request, leadId: string | null | undefined) {
  if (!leadId) return undefined;
  const access = await resolveLeadAccess(req);
  const lead = await LeadModel.findOne(
    applyLeadAccessFilter({ _id: parseObjectId(leadId, 'leadId'), tenantId: tenantObjectId(req) }, access),
  )
    .select('_id')
    .lean()
    .exec();
  if (!lead) throw new ApiException(404, 'lead.not_found');
  return lead._id;
}

function newFormNo(): string {
  const now = new Date();
  const stamp = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  return `LF-${stamp}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

export async function createLoanForm(req: Request) {
  const parsed = formBody.safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const tenantId = tenantObjectId(req);
  const owner = await resolveOwner(req, parsed.data.ownerEmployeeId);
  const leadId = await assertLeadVisible(req, parsed.data.leadId);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const row = await LoanFormModel.create({
        tenantId,
        formNo: newFormNo(),
        leadId,
        ownerEmployeeId: owner._id,
        branchId: owner.branchId,
        applicantName: parsed.data.applicantName,
        phone: parsed.data.phone,
        email: parsed.data.email,
        city: parsed.data.city,
        companyName: parsed.data.companyName,
        companyCategory: parsed.data.companyCategory,
        monthlyIncome: parsed.data.monthlyIncome,
        loanType: parsed.data.loanType,
        bankName: parsed.data.bankName,
        amount: parsed.data.amount,
        tenureMonths: parsed.data.tenureMonths,
        notes: parsed.data.notes,
        status: 'DRAFT',
      });
      await writeAudit(req, 'loanform.create', 'loan_form', { formId: String(row._id), formNo: row.formNo });
      const [item] = await withOwners([row.toObject() as FormRow], tenantId);
      return item;
    } catch (error) {
      if (!(typeof error === 'object' && error && 'code' in error && error.code === 11000)) throw error;
    }
  }
  throw new ApiException(500, 'loanform.number_failed');
}

export async function updateLoanForm(req: Request) {
  const parsed = formBody.partial().safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const row = await loadVisible(req);
  if (row.status !== 'DRAFT') throw new ApiException(409, 'loanform.locked');
  if (!isOwner(req, row) && !isSuperAdmin(req.authUser!.roleKeys)) throw new ApiException(403, 'auth.forbidden');

  const { leadId, ownerEmployeeId: _ignored, ...rest } = parsed.data;
  void _ignored;
  Object.assign(row, rest);
  if (leadId !== undefined) row.leadId = (await assertLeadVisible(req, leadId)) as never;
  await row.save();
  await writeAudit(req, 'loanform.update', 'loan_form', { formId: String(row._id) });
  const [item] = await withOwners([row.toObject() as FormRow], row.tenantId);
  return item;
}

export async function submitLoanForm(req: Request) {
  const row = await loadVisible(req);
  if (row.status !== 'DRAFT') throw new ApiException(409, 'loanform.locked');
  if (!isOwner(req, row) && !isSuperAdmin(req.authUser!.roleKeys)) throw new ApiException(403, 'auth.forbidden');
  row.status = 'SUBMITTED';
  row.submittedAt = new Date();
  await row.save();
  await writeAudit(req, 'loanform.submit', 'loan_form', { formId: String(row._id) });
  const [item] = await withOwners([row.toObject() as FormRow], row.tenantId);
  return item;
}

export async function decideLoanForm(req: Request, status: 'APPROVED' | 'REJECTED') {
  const parsed = z.object({ remarks: z.string().trim().max(500).optional().default('') }).safeParse(req.body ?? {});
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  if (status === 'REJECTED' && !parsed.data.remarks) throw new ApiException(400, 'loanform.remarks_required');
  const row = await loadVisible(req);
  if (row.status !== 'SUBMITTED') throw new ApiException(409, 'loanform.not_submitted');
  // Nobody approves their own form (Superadmin is exempt: no employee record).
  if (isOwner(req, row)) throw new ApiException(403, 'loanform.self_decision');
  row.status = status;
  row.decidedBy = new mongoose.Types.ObjectId(req.authUser!.id);
  row.decidedAt = new Date();
  row.decisionRemarks = parsed.data.remarks;
  await row.save();
  await writeAudit(req, `loanform.${status.toLowerCase()}`, 'loan_form', { formId: String(row._id) });
  const [item] = await withOwners([row.toObject() as FormRow], row.tenantId);
  return item;
}

export async function deleteLoanForm(req: Request) {
  const row = await loadVisible(req);
  if (row.status !== 'DRAFT') throw new ApiException(409, 'loanform.locked');
  if (!isOwner(req, row) && !isSuperAdmin(req.authUser!.roleKeys)) throw new ApiException(403, 'auth.forbidden');
  await row.deleteOne();
  await writeAudit(req, 'loanform.delete', 'loan_form', { formId: String(row._id) });
  return { id: String(row._id), deleted: true };
}
