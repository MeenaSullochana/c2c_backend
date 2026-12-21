import { z } from 'zod';
import type { Request } from 'express';
import mongoose from 'mongoose';
import { randomBytes } from 'node:crypto';
import { writeAudit } from './audit';
import { ApiException } from './http-error';
import { TenantModel } from './models';
import { BranchModel, CityModel } from './models-business';
import { OFFER_STATUSES, OfferLetterModel } from './models-modules';
import { parseObjectId, resolveLeadAccess, tenantObjectId, type LeadAccessContext } from './scope';
import { EMPLOYMENT_TYPES, ORG_ROLES, ORG_ROLE_LABELS, type OrgRole } from './shared';

const offerBody = z.object({
  candidateName: z.string().trim().min(2).max(120),
  candidateEmail: z.string().trim().email().max(255),
  candidatePhone: z.string().trim().max(30).optional().default(''),
  orgRole: z.enum(ORG_ROLES as unknown as [string, ...string[]]),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional().default('INTERNAL'),
  designationTitle: z.string().trim().max(120).optional().default(''),
  branchId: z.string().min(1),
  joiningDate: z.string().min(8),
  basicSalary: z.coerce.number().min(0).max(1e9).optional().default(0),
  hra: z.coerce.number().min(0).max(1e9).optional().default(0),
  allowances: z.coerce.number().min(0).max(1e9).optional().default(0),
  deductions: z.coerce.number().min(0).max(1e9).optional().default(0),
  validUntil: z.string().optional(),
  body: z.string().trim().max(8000).optional(),
});

type OfferRow = {
  _id: unknown;
  offerNo: string;
  candidateName: string;
  candidateEmail: string;
  candidatePhone?: string | null;
  orgRole: string;
  employmentType?: string | null;
  designationTitle?: string | null;
  branchId: unknown;
  joiningDate: Date;
  basicSalary?: number | null;
  hra?: number | null;
  allowances?: number | null;
  deductions?: number | null;
  validUntil?: Date | null;
  body: string;
  status: string;
  sentAt?: Date | null;
  respondedAt?: Date | null;
  revokedAt?: Date | null;
  createdAt?: Date;
};

function serialize(row: OfferRow, branchName = '') {
  const gross = (row.basicSalary ?? 0) + (row.hra ?? 0) + (row.allowances ?? 0);
  return {
    id: String(row._id),
    offerNo: row.offerNo,
    candidateName: row.candidateName,
    candidateEmail: row.candidateEmail,
    candidatePhone: row.candidatePhone ?? '',
    orgRole: row.orgRole,
    employmentType: row.employmentType ?? 'INTERNAL',
    designationTitle: row.designationTitle ?? '',
    branchId: String(row.branchId),
    branchName,
    joiningDate: row.joiningDate,
    basicSalary: row.basicSalary ?? 0,
    hra: row.hra ?? 0,
    allowances: row.allowances ?? 0,
    deductions: row.deductions ?? 0,
    netMonthly: gross - (row.deductions ?? 0),
    validUntil: row.validUntil ?? null,
    body: row.body,
    status: row.status,
    sentAt: row.sentAt ?? null,
    respondedAt: row.respondedAt ?? null,
    revokedAt: row.revokedAt ?? null,
    createdAt: row.createdAt ?? null,
  };
}

/** Offers are geographic: state / city / branch scope follow the creator's role; others see their own. */
function scopeFilter(req: Request, access: LeadAccessContext): Record<string, unknown> {
  const filter: Record<string, unknown> = { tenantId: tenantObjectId(req) };
  switch (access.scope) {
    case 'ALL':
      break;
    case 'STATE':
      if (access.stateId) filter.stateId = new mongoose.Types.ObjectId(access.stateId);
      break;
    case 'CITY':
      if (access.cityId) filter.cityId = new mongoose.Types.ObjectId(access.cityId);
      break;
    case 'BRANCH':
      if (access.branchId) filter.branchId = new mongoose.Types.ObjectId(access.branchId);
      break;
    default:
      filter.createdBy = new mongoose.Types.ObjectId(req.authUser!.id);
  }
  return filter;
}

async function branchNames(ids: unknown[]) {
  const rows = await BranchModel.find({ _id: { $in: ids } }).select('name').lean().exec();
  return new Map(rows.map((row) => [String(row._id), row.name]));
}

export async function listOfferLetters(req: Request) {
  const access = await resolveLeadAccess(req);
  const filter = scopeFilter(req, access);
  if (req.query.status) filter.status = String(req.query.status);
  const rows = await OfferLetterModel.find(filter).sort({ createdAt: -1 }).limit(300).lean().exec();
  const names = await branchNames(rows.map((row) => row.branchId));
  return rows.map((row) => serialize(row as OfferRow, names.get(String(row.branchId))));
}

async function loadScoped(req: Request) {
  const access = await resolveLeadAccess(req);
  const row = await OfferLetterModel.findOne({
    ...scopeFilter(req, access),
    _id: parseObjectId(req.params.id, 'offerId'),
  }).exec();
  if (!row) throw new ApiException(404, 'offer.not_found');
  return row;
}

export async function getOfferLetter(req: Request) {
  const row = await loadScoped(req);
  const names = await branchNames([row.branchId]);
  return serialize(row.toObject() as OfferRow, names.get(String(row.branchId)));
}

/** The branch an offer is for must sit inside the creator's own scope. */
async function resolveBranch(req: Request, branchId: string, access: LeadAccessContext) {
  const tenantId = tenantObjectId(req);
  const branch = await BranchModel.findOne({ _id: parseObjectId(branchId, 'branchId'), tenantId }).exec();
  if (!branch) throw new ApiException(404, 'hrm.branch_not_found');
  const city = await CityModel.findOne({ _id: branch.cityId, tenantId }).exec();
  if (!city) throw new ApiException(404, 'hrm.branch_not_found');
  const outside =
    (access.scope === 'BRANCH' && access.branchId && String(branch._id) !== access.branchId) ||
    (access.scope === 'CITY' && access.cityId && String(city._id) !== access.cityId) ||
    (access.scope === 'STATE' && access.stateId && String(city.stateId) !== access.stateId) ||
    ((access.scope === 'TEAM' || access.scope === 'SELF') && access.branchId && String(branch._id) !== access.branchId);
  if (outside) throw new ApiException(403, 'offer.out_of_scope');
  return { branch, city };
}

function parseDate(value: string | undefined, key: string): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ApiException(400, `offer.${key}_invalid`);
  return date;
}

const money = (value: number) => `INR ${value.toLocaleString('en-IN')}`;

/** Default English wording. Replace by sending `body` explicitly. */
function renderBody(input: {
  company: string;
  candidateName: string;
  title: string;
  branch: string;
  joiningDate: Date;
  basicSalary: number;
  hra: number;
  allowances: number;
  deductions: number;
  employmentType: string;
}) {
  const gross = input.basicSalary + input.hra + input.allowances;
  return [
    `Dear ${input.candidateName},`,
    '',
    `We are pleased to offer you the position of ${input.title} (${input.employmentType.toLowerCase()}) at ${input.company}, ${input.branch} branch, joining on ${input.joiningDate.toISOString().slice(0, 10)}.`,
    '',
    'Monthly compensation:',
    `  Basic salary: ${money(input.basicSalary)}`,
    `  HRA: ${money(input.hra)}`,
    `  Allowances: ${money(input.allowances)}`,
    `  Gross: ${money(gross)}`,
    `  Deductions: ${money(input.deductions)}`,
    `  Net: ${money(gross - input.deductions)}`,
    '',
    'This offer is subject to verification of your documents and company policies.',
    '',
    `Regards,\n${input.company}`,
  ].join('\n');
}

export async function createOfferLetter(req: Request) {
  const parsed = offerBody.safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const data = parsed.data;
  if (data.employmentType === 'CONTRACT' && data.orgRole !== 'ACQUISITION_MANAGER') {
    throw new ApiException(400, 'offer.contract_role_invalid');
  }
  const tenantId = tenantObjectId(req);
  const access = await resolveLeadAccess(req);
  const { branch, city } = await resolveBranch(req, data.branchId, access);
  const joiningDate = parseDate(data.joiningDate, 'joining_date');
  if (!joiningDate) throw new ApiException(400, 'validation.failed');
  const validUntil = parseDate(data.validUntil, 'valid_until');

  const tenant = await TenantModel.findById(tenantId).select('name brandName').lean().exec();
  const company = tenant?.brandName || tenant?.name || '';
  const title = data.designationTitle || ORG_ROLE_LABELS[data.orgRole as OrgRole] || data.orgRole;
  const body =
    data.body ||
    renderBody({
      company,
      candidateName: data.candidateName,
      title,
      branch: branch.name,
      joiningDate,
      basicSalary: data.basicSalary,
      hra: data.hra,
      allowances: data.allowances,
      deductions: data.deductions,
      employmentType: data.employmentType,
    });

  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const row = await OfferLetterModel.create({
        tenantId,
        offerNo: newOfferNo(),
        candidateName: data.candidateName,
        candidateEmail: data.candidateEmail,
        candidatePhone: data.candidatePhone,
        orgRole: data.orgRole,
        employmentType: data.employmentType,
        designationTitle: title,
        branchId: branch._id,
        cityId: city._id,
        stateId: city.stateId,
        joiningDate,
        basicSalary: data.basicSalary,
        hra: data.hra,
        allowances: data.allowances,
        deductions: data.deductions,
        validUntil,
        body,
        status: 'DRAFT',
        createdBy: new mongoose.Types.ObjectId(req.authUser!.id),
      });
      await writeAudit(req, 'offer.create', 'offer_letter', { offerId: String(row._id), offerNo: row.offerNo });
      return serialize(row.toObject() as OfferRow, branch.name);
    } catch (error) {
      if (!(typeof error === 'object' && error && 'code' in error && error.code === 11000)) throw error;
    }
  }
  throw new ApiException(500, 'offer.number_failed');
}

export async function updateOfferLetter(req: Request) {
  const parsed = offerBody.partial().safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const row = await loadScoped(req);
  if (row.status !== 'DRAFT') throw new ApiException(409, 'offer.locked');
  const data = parsed.data;
  if (data.branchId) {
    const access = await resolveLeadAccess(req);
    const { branch, city } = await resolveBranch(req, data.branchId, access);
    row.branchId = branch._id;
    row.cityId = city._id;
    row.stateId = city.stateId;
  }
  const { branchId: _b, joiningDate, validUntil, ...rest } = data;
  void _b;
  Object.assign(row, rest);
  if (joiningDate) row.joiningDate = parseDate(joiningDate, 'joining_date')!;
  if (validUntil !== undefined) row.validUntil = parseDate(validUntil, 'valid_until') as never;
  if (row.employmentType === 'CONTRACT' && row.orgRole !== 'ACQUISITION_MANAGER') {
    throw new ApiException(400, 'offer.contract_role_invalid');
  }
  await row.save();
  await writeAudit(req, 'offer.update', 'offer_letter', { offerId: String(row._id) });
  const names = await branchNames([row.branchId]);
  return serialize(row.toObject() as OfferRow, names.get(String(row.branchId)));
}

/**
 * Marks the letter as sent. Actual e-mail delivery goes through the Notification service queue
 * once that phase is built; until then `sentAt` records the hand-off.
 */
export async function sendOfferLetter(req: Request) {
  const row = await loadScoped(req);
  if (row.status !== 'DRAFT') throw new ApiException(409, 'offer.locked');
  if (row.validUntil && row.validUntil <= new Date()) throw new ApiException(400, 'offer.valid_until_invalid');
  row.status = 'SENT';
  row.sentAt = new Date();
  await row.save();
  await writeAudit(req, 'offer.send', 'offer_letter', { offerId: String(row._id) });
  const names = await branchNames([row.branchId]);
  return serialize(row.toObject() as OfferRow, names.get(String(row.branchId)));
}

export async function revokeOfferLetter(req: Request) {
  const row = await loadScoped(req);
  if (row.status !== 'DRAFT' && row.status !== 'SENT') throw new ApiException(409, 'offer.locked');
  row.status = 'REVOKED';
  row.revokedAt = new Date();
  await row.save();
  await writeAudit(req, 'offer.revoke', 'offer_letter', { offerId: String(row._id) });
  const names = await branchNames([row.branchId]);
  return serialize(row.toObject() as OfferRow, names.get(String(row.branchId)));
}

/** Records the candidate's answer to a sent offer. */
export async function respondOfferLetter(req: Request) {
  const parsed = z.object({ response: z.enum(['ACCEPTED', 'DECLINED']) }).safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const row = await loadScoped(req);
  if (row.status !== 'SENT') throw new ApiException(409, 'offer.locked');
  if (row.validUntil && row.validUntil <= new Date()) throw new ApiException(409, 'offer.expired');
  row.status = parsed.data.response;
  row.respondedAt = new Date();
  await row.save();
  await writeAudit(req, `offer.${parsed.data.response.toLowerCase()}`, 'offer_letter', { offerId: String(row._id) });
  const names = await branchNames([row.branchId]);
  return serialize(row.toObject() as OfferRow, names.get(String(row.branchId)));
}

function newOfferNo(): string {
  const now = new Date();
  const stamp = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  return `OL-${stamp}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

export { OFFER_STATUSES };
