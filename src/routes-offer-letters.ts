import { Router } from 'express';
import { PERMISSIONS } from './shared';
import { asyncHandler, requireAuth, requirePermission } from './middleware';
import {
  createOfferLetter,
  getOfferLetter,
  listOfferLetters,
  respondOfferLetter,
  revokeOfferLetter,
  sendOfferLetter,
  updateOfferLetter,
} from './services-offer-letters';

/** Mounted at /api/offer-letters. */
export const offerLetterRouter = Router();
offerLetterRouter.use(requireAuth);

offerLetterRouter.get(
  '/',
  requirePermission(PERMISSIONS.HRM_OFFER_LETTER_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await listOfferLetters(req));
  }),
);
offerLetterRouter.post(
  '/',
  requirePermission(PERMISSIONS.HRM_OFFER_LETTER_CREATE),
  asyncHandler(async (req, res) => {
    res.status(201).json(await createOfferLetter(req));
  }),
);
offerLetterRouter.get(
  '/:id',
  requirePermission(PERMISSIONS.HRM_OFFER_LETTER_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await getOfferLetter(req));
  }),
);
offerLetterRouter.patch(
  '/:id',
  requirePermission(PERMISSIONS.HRM_OFFER_LETTER_CREATE),
  asyncHandler(async (req, res) => {
    res.json(await updateOfferLetter(req));
  }),
);
offerLetterRouter.post(
  '/:id/send',
  requirePermission(PERMISSIONS.HRM_OFFER_LETTER_SEND),
  asyncHandler(async (req, res) => {
    res.json(await sendOfferLetter(req));
  }),
);
offerLetterRouter.post(
  '/:id/respond',
  requirePermission(PERMISSIONS.HRM_OFFER_LETTER_SEND),
  asyncHandler(async (req, res) => {
    res.json(await respondOfferLetter(req));
  }),
);
offerLetterRouter.post(
  '/:id/revoke',
  requirePermission(PERMISSIONS.HRM_OFFER_LETTER_REVOKE),
  asyncHandler(async (req, res) => {
    res.json(await revokeOfferLetter(req));
  }),
);
