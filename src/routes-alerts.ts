import { Router } from 'express';
import { PERMISSIONS } from './shared';
import { asyncHandler, requireAuth, requirePermission } from './middleware';
import { createAlert, deleteAlert, listMyAlerts, listSentAlerts, markAlertRead } from './services-alerts';

/** Mounted at /api/alerts. In-app alert inbox; push delivery arrives with the Notification phase. */
export const alertRouter = Router();
alertRouter.use(requireAuth);

alertRouter.get(
  '/',
  requirePermission(PERMISSIONS.ALERT_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await listMyAlerts(req));
  }),
);
alertRouter.get(
  '/sent',
  requirePermission(PERMISSIONS.ALERT_CREATE),
  asyncHandler(async (req, res) => {
    res.json(await listSentAlerts(req));
  }),
);
alertRouter.post(
  '/',
  requirePermission(PERMISSIONS.ALERT_CREATE),
  asyncHandler(async (req, res) => {
    res.status(201).json(await createAlert(req));
  }),
);
alertRouter.post(
  '/:id/read',
  requirePermission(PERMISSIONS.ALERT_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await markAlertRead(req));
  }),
);
alertRouter.delete(
  '/:id',
  requirePermission(PERMISSIONS.ALERT_CREATE),
  asyncHandler(async (req, res) => {
    res.json(await deleteAlert(req));
  }),
);
