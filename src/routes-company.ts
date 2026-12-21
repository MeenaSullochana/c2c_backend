import { Router } from 'express';
import { PERMISSIONS } from './shared';
import { asyncHandler, requireAuth, requirePermission } from './middleware';
import {
  companyMeta,
  createCompany,
  deleteCompany,
  importCompanies,
  listCompanies,
  updateCompany,
} from './services-company';

/** Mounted at /api/company-categories. Read = admin page + app; write = admin only. */
export const companyRouter = Router();
companyRouter.use(requireAuth);

companyRouter.get(
  '/',
  requirePermission(PERMISSIONS.COMPANY_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await listCompanies(req));
  }),
);
companyRouter.get(
  '/meta',
  requirePermission(PERMISSIONS.COMPANY_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await companyMeta(req));
  }),
);
companyRouter.post(
  '/import',
  requirePermission(PERMISSIONS.COMPANY_MANAGE),
  asyncHandler(async (req, res) => {
    res.json(await importCompanies(req));
  }),
);
companyRouter.post(
  '/',
  requirePermission(PERMISSIONS.COMPANY_MANAGE),
  asyncHandler(async (req, res) => {
    res.status(201).json(await createCompany(req));
  }),
);
companyRouter.patch(
  '/:id',
  requirePermission(PERMISSIONS.COMPANY_MANAGE),
  asyncHandler(async (req, res) => {
    res.json(await updateCompany(req));
  }),
);
companyRouter.delete(
  '/:id',
  requirePermission(PERMISSIONS.COMPANY_MANAGE),
  asyncHandler(async (req, res) => {
    res.json(await deleteCompany(req));
  }),
);
