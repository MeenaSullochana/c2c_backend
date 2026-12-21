import type { Request } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { writeAudit } from './audit';
import { ApiException } from './http-error';
import { TenantModel } from './models';
import { GoogleReviewModel } from './models-business';
import { escapeRegex } from './company-rows';
import { parseObjectId, tenantObjectId } from './scope';
import { LOAN_TYPE_LABELS, LOAN_TYPES } from './shared';

const REVIEW_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
const MAX_SUBMISSIONS_PER_DAY = 30;

const optionalUrl = z
  .string()
  .trim()
  .max(500)
  .refine((value) => value === '' || /^https:\/\//i.test(value), 'review.url_invalid');

const optionalLoanType = z
  .string()
  .trim()
  .refine((value) => value === '' || (LOAN_TYPES as readonly string[]).includes(value), 'validation.failed');

const reviewFields = {
  reviewerName: z.string().trim().min(2).max(80),
  rating: z.coerce.number().int().min(1).max(5),
  comment: z.string().trim().min(5).max(1000),
  city: z.string().trim().max(80).optional(),
  loanType: optionalLoanType.optional(),
  reviewUrl: optionalUrl.optional(),
};

function serialize(row: {
  _id: unknown;
  reviewerName: string;
  rating: number;
  comment: string;
  city?: string | null;
  loanType?: string | null;
  reviewUrl?: string | null;
  source?: string | null;
  status: string;
  submittedByName?: string | null;
  createdAt?: Date;
  decidedAt?: Date | null;
}) {
  return {
    id: String(row._id),
    reviewerName: row.reviewerName,
    rating: row.rating,
    comment: row.comment,
    city: row.city ?? '',
    loanType: row.loanType ?? '',
    reviewUrl: row.reviewUrl ?? '',
    source: row.source ?? 'APP',
    status: row.status,
    submittedByName: row.submittedByName ?? '',
    createdAt: row.createdAt ?? null,
    decidedAt: row.decidedAt ?? null,
  };
}

/** Review page link the app opens/shares. Only returns the public Google link. */
export async function getReviewConfig(req: Request) {
  const tenant = await TenantModel.findById(tenantObjectId(req)).lean().exec();
  return { googleReviewUrl: tenant?.googleReviewUrl ?? '' };
}

/** Called from the app. Stored as PENDING until an admin approves it for the website. */
export async function submitReview(req: Request) {
  const parsed = z.object(reviewFields).safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');

  const tenantId = tenantObjectId(req);
  const userId = new mongoose.Types.ObjectId(req.authUser!.id);
  const recent = await GoogleReviewModel.countDocuments({
    tenantId,
    submittedBy: userId,
    createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
  });
  if (recent >= MAX_SUBMISSIONS_PER_DAY) throw new ApiException(429, 'review.rate_limited');

  const row = await GoogleReviewModel.create({
    tenantId,
    reviewerName: parsed.data.reviewerName,
    rating: parsed.data.rating,
    comment: parsed.data.comment,
    city: parsed.data.city ?? '',
    loanType: parsed.data.loanType ?? '',
    reviewUrl: parsed.data.reviewUrl ?? '',
    source: 'APP',
    status: 'PENDING',
    submittedBy: userId,
    submittedByName: `${req.authUser!.firstName} ${req.authUser!.lastName}`.trim(),
  });
  await writeAudit(req, 'review.submit', 'google_review', { id: String(row._id) });
  return serialize(row);
}

export async function listMyReviews(req: Request) {
  const rows = await GoogleReviewModel.find({
    tenantId: tenantObjectId(req),
    submittedBy: new mongoose.Types.ObjectId(req.authUser!.id),
  })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean()
    .exec();
  return rows.map(serialize);
}

export async function listReviews(req: Request) {
  const query = z
    .object({
      status: z.enum(REVIEW_STATUSES).optional(),
      search: z.string().trim().max(120).optional(),
    })
    .safeParse(req.query);
  if (!query.success) throw new ApiException(400, 'validation.failed');

  const tenantId = tenantObjectId(req);
  const filter: Record<string, unknown> = { tenantId };
  if (query.data.status) filter.status = query.data.status;
  if (query.data.search) {
    const pattern = new RegExp(escapeRegex(query.data.search), 'i');
    filter.$or = [{ reviewerName: pattern }, { comment: pattern }, { city: pattern }];
  }

  const [rows, counts] = await Promise.all([
    GoogleReviewModel.find(filter).sort({ createdAt: -1 }).limit(500).lean().exec(),
    GoogleReviewModel.aggregate<{ _id: string; count: number }>([
      { $match: { tenantId } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
  ]);
  const summary: Record<string, number> = { PENDING: 0, APPROVED: 0, REJECTED: 0 };
  for (const item of counts) summary[item._id] = item.count;
  return { items: rows.map(serialize), summary };
}

/** Admin-entered review; goes live immediately unless a status is given. */
export async function createReview(req: Request) {
  const parsed = z
    .object({ ...reviewFields, status: z.enum(REVIEW_STATUSES).optional() })
    .safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');

  const status = parsed.data.status ?? 'APPROVED';
  const row = await GoogleReviewModel.create({
    tenantId: tenantObjectId(req),
    reviewerName: parsed.data.reviewerName,
    rating: parsed.data.rating,
    comment: parsed.data.comment,
    city: parsed.data.city ?? '',
    loanType: parsed.data.loanType ?? '',
    reviewUrl: parsed.data.reviewUrl ?? '',
    source: 'ADMIN',
    status,
    submittedBy: new mongoose.Types.ObjectId(req.authUser!.id),
    submittedByName: `${req.authUser!.firstName} ${req.authUser!.lastName}`.trim(),
    decidedBy: status === 'PENDING' ? undefined : new mongoose.Types.ObjectId(req.authUser!.id),
    decidedAt: status === 'PENDING' ? undefined : new Date(),
  });
  await writeAudit(req, 'review.create', 'google_review', { id: String(row._id), status });
  return serialize(row);
}

export async function updateReview(req: Request) {
  const parsed = z
    .object({
      reviewerName: reviewFields.reviewerName.optional(),
      rating: reviewFields.rating.optional(),
      comment: reviewFields.comment.optional(),
      city: reviewFields.city,
      loanType: reviewFields.loanType,
      reviewUrl: reviewFields.reviewUrl,
      status: z.enum(REVIEW_STATUSES).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) throw new ApiException(400, 'validation.failed');

  const row = await GoogleReviewModel.findOne({
    _id: parseObjectId(req.params.id, 'reviewId'),
    tenantId: tenantObjectId(req),
  }).exec();
  if (!row) throw new ApiException(404, 'review.not_found');

  const data = parsed.data;
  if (data.reviewerName !== undefined) row.reviewerName = data.reviewerName;
  if (data.rating !== undefined) row.rating = data.rating;
  if (data.comment !== undefined) row.comment = data.comment;
  if (data.city !== undefined) row.city = data.city;
  if (data.loanType !== undefined) row.loanType = data.loanType;
  if (data.reviewUrl !== undefined) row.reviewUrl = data.reviewUrl;
  if (data.status && data.status !== row.status) {
    row.status = data.status;
    row.decidedBy = new mongoose.Types.ObjectId(req.authUser!.id);
    row.decidedAt = new Date();
  }
  await row.save();
  await writeAudit(req, 'review.update', 'google_review', {
    id: String(row._id),
    status: row.status,
  });
  return serialize(row);
}

export async function deleteReview(req: Request) {
  const row = await GoogleReviewModel.findOneAndDelete({
    _id: parseObjectId(req.params.id, 'reviewId'),
    tenantId: tenantObjectId(req),
  }).exec();
  if (!row) throw new ApiException(404, 'review.not_found');
  await writeAudit(req, 'review.delete', 'google_review', { id: String(row._id) });
  return { id: String(row._id), deleted: true };
}

/** Public website feed: approved reviews only, no internal fields. */
export async function listPublicReviews(req: Request) {
  const slug = String(req.query.tenantSlug || 'acme-hr');
  const tenant = await TenantModel.findOne({ slug, status: 'ACTIVE' }).exec();
  if (!tenant) throw new ApiException(404, 'auth.tenant_required');
  const rows = await GoogleReviewModel.find({ tenantId: tenant._id, status: 'APPROVED' })
    .sort({ createdAt: -1 })
    .limit(30)
    .lean()
    .exec();
  return {
    googleReviewUrl: tenant.googleReviewUrl ?? '',
    reviews: rows.map((row) => ({
      id: String(row._id),
      name: row.reviewerName,
      city: row.city ?? '',
      loan: row.loanType
        ? (LOAN_TYPE_LABELS as Record<string, string>)[row.loanType] ?? row.loanType
        : '',
      rating: row.rating,
      text: row.comment,
    })),
  };
}
