import { Router } from 'express';
import { PERMISSIONS } from './shared';
import { asyncHandler, requireAnyPermission, requireAuth, requirePermission } from './middleware';
import { callQueue, callReport, listCalls, logCall } from './services-dialer';

/**
 * Mounted at /api/dialer. Logs calls and reports on them; the telephony provider is connected
 * later through the Integration Engine (no provider code lives here).
 */
export const dialerRouter = Router();
dialerRouter.use(requireAuth);

dialerRouter.get(
  '/queue',
  requireAnyPermission(PERMISSIONS.DIALER_USE, PERMISSIONS.DIALER_QUEUE_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await callQueue(req));
  }),
);
dialerRouter.post(
  '/calls',
  requirePermission(PERMISSIONS.DIALER_USE),
  asyncHandler(async (req, res) => {
    res.status(201).json(await logCall(req));
  }),
);
dialerRouter.get(
  '/calls',
  requireAnyPermission(PERMISSIONS.DIALER_USE, PERMISSIONS.DIALER_REPORT_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await listCalls(req));
  }),
);
dialerRouter.get(
  '/report',
  requirePermission(PERMISSIONS.DIALER_REPORT_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await callReport(req));
  }),
);
