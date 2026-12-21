import { Router } from 'express';
import { PERMISSIONS } from './shared';
import { asyncHandler, requireAuth, requirePermission } from './middleware';
import {
  createLoanForm,
  decideLoanForm,
  deleteLoanForm,
  getLoanForm,
  listLoanForms,
  submitLoanForm,
  updateLoanForm,
} from './services-loan-forms';

/** Mounted at /api/loan-forms. Visibility follows the data scope of the signed-in user. */
export const loanFormRouter = Router();
loanFormRouter.use(requireAuth);

loanFormRouter.get(
  '/',
  requirePermission(PERMISSIONS.LOAN_FORM_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await listLoanForms(req));
  }),
);
loanFormRouter.post(
  '/',
  requirePermission(PERMISSIONS.LOAN_FORM_CREATE),
  asyncHandler(async (req, res) => {
    res.status(201).json(await createLoanForm(req));
  }),
);
loanFormRouter.get(
  '/:id',
  requirePermission(PERMISSIONS.LOAN_FORM_VIEW),
  asyncHandler(async (req, res) => {
    res.json(await getLoanForm(req));
  }),
);
loanFormRouter.patch(
  '/:id',
  requirePermission(PERMISSIONS.LOAN_FORM_UPDATE),
  asyncHandler(async (req, res) => {
    res.json(await updateLoanForm(req));
  }),
);
loanFormRouter.post(
  '/:id/submit',
  requirePermission(PERMISSIONS.LOAN_FORM_SUBMIT),
  asyncHandler(async (req, res) => {
    res.json(await submitLoanForm(req));
  }),
);
loanFormRouter.post(
  '/:id/approve',
  requirePermission(PERMISSIONS.LOAN_FORM_APPROVE),
  asyncHandler(async (req, res) => {
    res.json(await decideLoanForm(req, 'APPROVED'));
  }),
);
loanFormRouter.post(
  '/:id/reject',
  requirePermission(PERMISSIONS.LOAN_FORM_APPROVE),
  asyncHandler(async (req, res) => {
    res.json(await decideLoanForm(req, 'REJECTED'));
  }),
);
loanFormRouter.delete(
  '/:id',
  requirePermission(PERMISSIONS.LOAN_FORM_DELETE),
  asyncHandler(async (req, res) => {
    res.json(await deleteLoanForm(req));
  }),
);
