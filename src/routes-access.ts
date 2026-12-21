import { Router } from 'express';
import { PERMISSIONS } from './shared';
import { asyncHandler, requireAuth, requirePermission } from './middleware';
import {
  createLoginForEmployee,
  getAccessOverview,
  updateUserPermissions,
} from './services-access';

/** Mounted at /api/access. Superadmin (or anyone holding role.assign) delegates permissions here. */
export const accessRouter = Router();
accessRouter.use(requireAuth, requirePermission(PERMISSIONS.ROLE_ASSIGN));

accessRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(await getAccessOverview(req));
  }),
);
accessRouter.post(
  '/users',
  asyncHandler(async (req, res) => {
    res.status(201).json(await createLoginForEmployee(req));
  }),
);
accessRouter.patch(
  '/users/:id',
  asyncHandler(async (req, res) => {
    res.json(await updateUserPermissions(req));
  }),
);
