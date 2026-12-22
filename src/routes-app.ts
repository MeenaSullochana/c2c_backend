import { Router } from 'express';
import { PERMISSIONS } from './shared';
import { asyncHandler, requireAuth, requirePermission } from './middleware';
import { appBootstrap } from './services-access';
import { getTeamMember, listTeam } from './services-team';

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

/** "My team": the employees under the signed-in manager (Business Head sees everyone). */
appRouter.get(
  '/team',
  requirePermission(PERMISSIONS.APP_MODULE_TEAM),
  requirePermission(PERMISSIONS.TEAM_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await listTeam(req));
  }),
);
appRouter.get(
  '/team/:id',
  requirePermission(PERMISSIONS.APP_MODULE_TEAM),
  requirePermission(PERMISSIONS.TEAM_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await getTeamMember(req));
  }),
);
