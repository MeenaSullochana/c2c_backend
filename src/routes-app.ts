import { Router } from 'express';
import { PERMISSIONS } from './shared';
import { asyncHandler, requireAuth, requirePermission } from './middleware';
import { appBootstrap } from './services-access';

/**
 * Mounted at /api/app. The mobile app calls `bootstrap` once after login and builds its menu from
 * `modules` (the `app.module.*` permissions), so modules are never hard-coded in the client.
 */
export const appRouter = Router();
appRouter.use(requireAuth, requirePermission(PERMISSIONS.APP_ACCESS));

appRouter.get(
  '/bootstrap',
  asyncHandler(async (req, res) => {
    res.json(await appBootstrap(req));
  }),
);
