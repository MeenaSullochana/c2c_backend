import type { Request } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { writeAudit } from './audit';
import {
  MAX_IMPORT_ROWS,
  cleanText,
  escapeRegex,
  normalizeKey,
  prepareImportRows,
} from './company-rows';
import { ApiException } from './http-error';
import { CompanyCategoryModel } from './models-business';
import { parseObjectId, tenantObjectId } from './scope';
import { PERMISSIONS } from './shared';

const nameField = z.string().trim().min(1).max(160);

function canManage(req: Request): boolean {
  return req.authUser?.permissions.includes(PERMISSIONS.COMPANY_MANAGE) ?? false;
}

function serialize(row: {
  _id: unknown;
  bankName: string;
  companyName: string;
  companyCategory: string;
  status?: string | null;
  updatedAt?: Date;
}) {
  return {
    id: String(row._id),
    bankName: row.bankName,
    companyName: row.companyName,
    companyCategory: row.companyCategory,
    status: row.status ?? 'ACTIVE',
    updatedAt: row.updatedAt ?? null,
  };
}

function isDuplicate(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

/** List for both the admin page and the app. Non-managers only ever see ACTIVE rows. */
export async function listCompanies(req: Request) {
  const query = z
    .object({
      search: z.string().trim().max(120).optional(),
      bank: z.string().trim().max(120).optional(),
      category: z.string().trim().max(80).optional(),
      status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(200).default(50),
    })
    .safeParse(req.query);
  if (!query.success) throw new ApiException(400, 'validation.failed');
  const { search, bank, category, status, page, pageSize } = query.data;

  const filter: Record<string, unknown> = { tenantId: tenantObjectId(req) };
  if (canManage(req)) {
    if (status) filter.status = status;
  } else {
    filter.status = 'ACTIVE';
  }
  if (bank) filter.bankKey = normalizeKey(bank);
  if (category) {
    filter.companyCategory = new RegExp(`^${escapeRegex(cleanText(category))}$`, 'i');
  }
  if (search) {
    const pattern = new RegExp(escapeRegex(cleanText(search)), 'i');
    filter.$or = [{ bankName: pattern }, { companyName: pattern }, { companyCategory: pattern }];
  }

  const [rows, total] = await Promise.all([
    CompanyCategoryModel.find(filter)
      .sort({ bankName: 1, companyName: 1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .lean()
      .exec(),
    CompanyCategoryModel.countDocuments(filter),
  ]);

  return { items: rows.map(serialize), total, page, pageSize };
}

/** Distinct banks and categories, used for the app and admin filter dropdowns. */
export async function companyMeta(req: Request) {
  const filter: Record<string, unknown> = { tenantId: tenantObjectId(req) };
  if (!canManage(req)) filter.status = 'ACTIVE';
  const [banks, categories, total] = await Promise.all([
    CompanyCategoryModel.distinct('bankName', filter),
    CompanyCategoryModel.distinct('companyCategory', filter),
    CompanyCategoryModel.countDocuments(filter),
  ]);
  const sort = (values: string[]) => values.sort((a, b) => a.localeCompare(b));
  return { banks: sort(banks as string[]), categories: sort(categories as string[]), total };
}

export async function createCompany(req: Request) {
  const parsed = z
    .object({ bankName: nameField, companyName: nameField, companyCategory: nameField })
    .safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');
  const bankName = cleanText(parsed.data.bankName);
  const companyName = cleanText(parsed.data.companyName);
  try {
    const row = await CompanyCategoryModel.create({
      tenantId: tenantObjectId(req),
      bankName,
      companyName,
      companyCategory: cleanText(parsed.data.companyCategory),
      bankKey: normalizeKey(bankName),
      companyKey: normalizeKey(companyName),
      status: 'ACTIVE',
      createdBy: new mongoose.Types.ObjectId(req.authUser!.id),
    });
    await writeAudit(req, 'company.create', 'company_category', { id: String(row._id) });
    return serialize(row);
  } catch (error) {
    if (isDuplicate(error)) throw new ApiException(409, 'company.exists');
    throw error;
  }
}

export async function updateCompany(req: Request) {
  const parsed = z
    .object({
      bankName: nameField.optional(),
      companyName: nameField.optional(),
      companyCategory: nameField.optional(),
      status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');

  const row = await CompanyCategoryModel.findOne({
    _id: parseObjectId(req.params.id, 'companyId'),
    tenantId: tenantObjectId(req),
  }).exec();
  if (!row) throw new ApiException(404, 'company.not_found');

  if (parsed.data.bankName) {
    row.bankName = cleanText(parsed.data.bankName);
    row.bankKey = normalizeKey(row.bankName);
  }
  if (parsed.data.companyName) {
    row.companyName = cleanText(parsed.data.companyName);
    row.companyKey = normalizeKey(row.companyName);
  }
  if (parsed.data.companyCategory) row.companyCategory = cleanText(parsed.data.companyCategory);
  if (parsed.data.status) row.status = parsed.data.status;

  try {
    await row.save();
  } catch (error) {
    if (isDuplicate(error)) throw new ApiException(409, 'company.exists');
    throw error;
  }
  await writeAudit(req, 'company.update', 'company_category', { id: String(row._id) });
  return serialize(row);
}

export async function deleteCompany(req: Request) {
  const row = await CompanyCategoryModel.findOneAndDelete({
    _id: parseObjectId(req.params.id, 'companyId'),
    tenantId: tenantObjectId(req),
  }).exec();
  if (!row) throw new ApiException(404, 'company.not_found');
  await writeAudit(req, 'company.delete', 'company_category', { id: String(row._id) });
  return { id: String(row._id), deleted: true };
}

/**
 * Bulk upload. The admin page parses the Excel/CSV file in the browser and sends plain rows
 * (Bank Name, Company Name, Company Category). Existing bank + company pairs are updated.
 */
export async function importCompanies(req: Request) {
  const parsed = z.object({ rows: z.array(z.unknown()).min(1).max(MAX_IMPORT_ROWS) }).safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'company.import_size');

  const tenantId = tenantObjectId(req);
  const createdBy = new mongoose.Types.ObjectId(req.authUser!.id);
  const { valid, errors, duplicatesInFile } = prepareImportRows(parsed.data.rows);

  let created = 0;
  let updated = 0;
  const chunkSize = 1000;
  for (let start = 0; start < valid.length; start += chunkSize) {
    const chunk = valid.slice(start, start + chunkSize);
    const result = await CompanyCategoryModel.bulkWrite(
      chunk.map((item) => ({
        updateOne: {
          filter: { tenantId, bankKey: item.bankKey, companyKey: item.companyKey },
          update: {
            $set: {
              bankName: item.bankName,
              companyName: item.companyName,
              companyCategory: item.companyCategory,
            },
            $setOnInsert: { status: 'ACTIVE', createdBy },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
    created += result.upsertedCount;
    updated += result.modifiedCount;
  }

  await writeAudit(req, 'company.import', 'company_category', {
    received: parsed.data.rows.length,
    created,
    updated,
    invalid: errors.length,
  });

  return {
    received: parsed.data.rows.length,
    created,
    updated,
    unchanged: Math.max(0, valid.length - created - updated),
    duplicatesInFile,
    errors: errors.slice(0, 200),
    errorCount: errors.length,
  };
}
