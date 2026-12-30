import { Router, type Request } from 'express';
import { PERMISSIONS } from './shared';
import { asyncHandler, requireAuth, requirePermission } from './middleware';
import { appBootstrap } from './services-access';
import {
  getTeamBranch,
  getTeamHierarchy,
  getTeamMember,
  getTeamUnder,
  listTeam,
  listTeamBranches,
} from './services-team';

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

/**
 * "My team": the employees under the signed-in manager (Business Head sees everyone).
 * Fixed paths come before `/team/:id`.
 */
const teamRoutes: Array<[string, (req: Request) => Promise<unknown>]> = [
  ['/team', listTeam],
  ['/team/hierarchy', getTeamHierarchy],
  ['/team/branches', listTeamBranches],
  ['/team/under/:id', getTeamUnder],
  ['/team/branch/:id', getTeamBranch],
  ['/team/:id', getTeamMember],
];
for (const [path, handler] of teamRoutes) {
  appRouter.get(
    path,
    requirePermission(PERMISSIONS.APP_MODULE_TEAM),
    requirePermission(PERMISSIONS.TEAM_VIEW),
    asyncHandler(async (req, res) => {
      res.json(await handler(req));
    }),
  );
}
