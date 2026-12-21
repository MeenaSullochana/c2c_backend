import { Router } from 'express';
import { PERMISSIONS } from './shared';
import { asyncHandler, requireAuth, requirePermission } from './middleware';
import {
  createReview,
  deleteReview,
  getReviewConfig,
  listMyReviews,
  listReviews,
  submitReview,
  updateReview,
} from './services-reviews';

/** Mounted at /api/reviews. App routes need review.submit; admin routes need review.view/manage. */
export const reviewRouter = Router();
reviewRouter.use(requireAuth);

// --- App ---
reviewRouter.get(
  '/config',
  requirePermission(PERMISSIONS.REVIEW_SUBMIT),
  asyncHandler(async (req, res) => {
    res.json(await getReviewConfig(req));
  }),
);
reviewRouter.get(
  '/mine',
  requirePermission(PERMISSIONS.REVIEW_SUBMIT),
  asyncHandler(async (req, res) => {
    res.json(await listMyReviews(req));
  }),
);
reviewRouter.post(
  '/',
  requirePermission(PERMISSIONS.REVIEW_SUBMIT),
  asyncHandler(async (req, res) => {
    res.status(201).json(await submitReview(req));
  }),
);

// --- Admin ---
reviewRouter.get(
  '/',
  requirePermission(PERMISSIONS.REVIEW_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await listReviews(req));
  }),
);
reviewRouter.post(
  '/admin',
  requirePermission(PERMISSIONS.REVIEW_APPROVE),
  asyncHandler(async (req, res) => {
    res.status(201).json(await createReview(req));
  }),
);
reviewRouter.patch(
  '/:id',
  requirePermission(PERMISSIONS.REVIEW_APPROVE),
  asyncHandler(async (req, res) => {
    res.json(await updateReview(req));
  }),
);
reviewRouter.delete(
  '/:id',
  requirePermission(PERMISSIONS.REVIEW_DELETE),
  asyncHandler(async (req, res) => {
    res.json(await deleteReview(req));
  }),
);
