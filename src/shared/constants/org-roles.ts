import { PERMISSIONS, type PermissionKey } from './permissions';
import { ROLE_KEYS } from './roles';

/** App field roles (hierarchy top → bottom). Superadmin is tenant.owner, not an org role. */
export const ORG_ROLES = [
  'BUSINESS_HEAD',
  'REGIONAL_HEAD',
  'AREA_HEAD',
  'BRANCH_MANAGER',
  'SALES_MANAGER',
  'ACQUISITION_MANAGER',
] as const;

export type OrgRole = (typeof ORG_ROLES)[number];
export type CanonicalOrgRole = OrgRole;

/** @deprecated use ORG_ROLES */
export const CANONICAL_ORG_ROLES = ORG_ROLES;

export const ORG_ROLE_LABELS: Record<OrgRole, string> = {
  BUSINESS_HEAD: 'Business Head',
  REGIONAL_HEAD: 'Regional Head',
  AREA_HEAD: 'Area Head',
  BRANCH_MANAGER: 'Branch Manager',
  SALES_MANAGER: 'Sales Manager',
  ACQUISITION_MANAGER: 'Acquisition Manager',
};

export const ORG_ROLE_SCOPE: Record<OrgRole, 'ALL' | 'STATE' | 'CITY' | 'BRANCH' | 'TEAM' | 'SELF'> = {
  BUSINESS_HEAD: 'ALL',
  REGIONAL_HEAD: 'STATE',
  AREA_HEAD: 'CITY',
  BRANCH_MANAGER: 'BRANCH',
  SALES_MANAGER: 'TEAM',
  ACQUISITION_MANAGER: 'SELF',
};

export function normalizeOrgRole(orgRole: string | null | undefined): OrgRole | null {
  if (!orgRole) return null;
  return (ORG_ROLES as readonly string[]).includes(orgRole) ? (orgRole as OrgRole) : null;
}

export function isCompanyWideRole(orgRole: string | null | undefined): boolean {
  return normalizeOrgRole(orgRole) === 'BUSINESS_HEAD';
}

export const ROLES_REQUIRING_MANAGER: OrgRole[] = ['SALES_MANAGER'];
export const ROLES_REQUIRING_SUPERVISOR: OrgRole[] = ['ACQUISITION_MANAGER'];

export const MANAGER_ORG_ROLES: OrgRole[] = [
  'BUSINESS_HEAD',
  'REGIONAL_HEAD',
  'AREA_HEAD',
  'BRANCH_MANAGER',
];

export const SUPERVISOR_ORG_ROLES: OrgRole[] = ['SALES_MANAGER', 'BRANCH_MANAGER'];

const ROLE_PERMISSIONS_BASE: Record<OrgRole, PermissionKey[]> = {
  BUSINESS_HEAD: [
    PERMISSIONS.TENANT_VIEW,
    PERMISSIONS.LOCATION_VIEW,
    PERMISSIONS.BRANCH_VIEW,
    PERMISSIONS.HRM_EMPLOYEE_VIEW,
    PERMISSIONS.HRM_LEAVE_VIEW,
    PERMISSIONS.HRM_ATTENDANCE_VIEW,
    PERMISSIONS.LEAD_VIEW,
    PERMISSIONS.LEAD_CREATE,
    PERMISSIONS.LEAD_UPDATE,
    PERMISSIONS.LEAD_IMPORT,
  ],
  REGIONAL_HEAD: [
    PERMISSIONS.TENANT_VIEW,
    PERMISSIONS.LOCATION_VIEW,
    PERMISSIONS.BRANCH_VIEW,
    PERMISSIONS.HRM_EMPLOYEE_VIEW,
    PERMISSIONS.LEAD_VIEW,
    PERMISSIONS.LEAD_CREATE,
    PERMISSIONS.LEAD_UPDATE,
    PERMISSIONS.LEAD_IMPORT,
  ],
  AREA_HEAD: [
    PERMISSIONS.TENANT_VIEW,
    PERMISSIONS.LOCATION_VIEW,
    PERMISSIONS.BRANCH_VIEW,
    PERMISSIONS.HRM_EMPLOYEE_VIEW,
    PERMISSIONS.LEAD_VIEW,
    PERMISSIONS.LEAD_CREATE,
    PERMISSIONS.LEAD_UPDATE,
    PERMISSIONS.LEAD_IMPORT,
  ],
  BRANCH_MANAGER: [
    PERMISSIONS.BRANCH_VIEW,
    PERMISSIONS.HRM_EMPLOYEE_VIEW,
    PERMISSIONS.HRM_LEAVE_MANAGE,
    PERMISSIONS.HRM_ATTENDANCE_VIEW,
    PERMISSIONS.LEAD_VIEW,
    PERMISSIONS.LEAD_CREATE,
    PERMISSIONS.LEAD_UPDATE,
    PERMISSIONS.LEAD_IMPORT,
  ],
  SALES_MANAGER: [
    PERMISSIONS.HRM_EMPLOYEE_VIEW,
    PERMISSIONS.LEAD_VIEW,
    PERMISSIONS.LEAD_CREATE,
    PERMISSIONS.LEAD_UPDATE,
    PERMISSIONS.LEAD_IMPORT,
  ],
  ACQUISITION_MANAGER: [
    PERMISSIONS.LEAD_VIEW,
    PERMISSIONS.LEAD_CREATE,
    PERMISSIONS.LEAD_UPDATE,
    PERMISSIONS.HRM_LEAVE_VIEW,
  ],
};

/** Every field role can sign in to the app, browse company categories and submit Google reviews. */
export const APP_BASELINE_PERMISSIONS: PermissionKey[] = [
  PERMISSIONS.APP_ACCESS,
  PERMISSIONS.APP_MODULE_COMPANY,
  PERMISSIONS.APP_MODULE_REVIEW,
  PERMISSIONS.COMPANY_VIEW,
  PERMISSIONS.REVIEW_SUBMIT,
];

const P = PERMISSIONS;

const ALL_APP_MODULES: PermissionKey[] = [
  P.APP_MODULE_LEADS,
  P.APP_MODULE_DIALER,
  P.APP_MODULE_ATTENDANCE,
  P.APP_MODULE_HRM,
  P.APP_MODULE_LOAN_FORM,
  P.APP_MODULE_COMPANY,
  P.APP_MODULE_ALERTS,
  P.APP_MODULE_REVIEW,
];

/** "My team" screen in the app. Acquisition Managers have no one under them, so they never get it. */
export const TEAM_APP_PERMISSIONS: PermissionKey[] = [
  P.APP_MODULE_TEAM,
  P.TEAM_VIEW,
  P.TEAM_PERFORMANCE_VIEW,
  P.HRM_EMPLOYEE_VIEW,
];

/** Manager-level (read/approve/oversee) additions shared by Area, Regional and Business Head. */
const OVERSIGHT_PERMISSIONS: PermissionKey[] = [
  P.LEAD_ASSIGN,
  P.LEAD_FOLLOWUP_VIEW,
  P.LEAD_FOLLOWUP_CREATE,
  P.DIALER_REPORT_VIEW,
  P.HRM_ATTENDANCE_VIEW,
  P.HRM_LEAVE_VIEW,
  P.HRM_LEAVE_APPLY,
  P.HRM_LEAVE_APPROVE,
  P.HRM_PAYSLIP_VIEW,
  P.HRM_OFFER_LETTER_VIEW,
  P.LOAN_FORM_VIEW,
  P.REVIEW_VIEW,
  P.ALERT_VIEW,
  P.ALERT_CREATE,
  P.REPORT_VIEW,
  ...ALL_APP_MODULES,
  ...TEAM_APP_PERMISSIONS,
];

/**
 * Detailed (module.resource.action) defaults, added on top of the legacy base above.
 * Lead status changes belong to the Acquisition Manager only: managers can view, assign and
 * follow up but do not get `lead.status.update`.
 */
const ROLE_PERMISSIONS_DETAILED: Record<OrgRole, PermissionKey[]> = {
  ACQUISITION_MANAGER: [
    P.LEAD_STATUS_UPDATE,
    P.LEAD_FOLLOWUP_VIEW,
    P.LEAD_FOLLOWUP_CREATE,
    P.DIALER_USE,
    P.HRM_ATTENDANCE_VIEW,
    P.HRM_ATTENDANCE_MARK,
    P.HRM_LEAVE_APPLY,
    P.HRM_PAYSLIP_VIEW,
    P.LOAN_FORM_VIEW,
    P.LOAN_FORM_CREATE,
    P.LOAN_FORM_UPDATE,
    P.LOAN_FORM_SUBMIT,
    P.ALERT_VIEW,
    ...ALL_APP_MODULES,
  ],
  SALES_MANAGER: [
    P.LEAD_ASSIGN,
    P.LEAD_FOLLOWUP_VIEW,
    P.LEAD_FOLLOWUP_CREATE,
    P.DIALER_USE,
    P.DIALER_QUEUE_VIEW,
    P.DIALER_REPORT_VIEW,
    P.HRM_ATTENDANCE_VIEW,
    P.HRM_ATTENDANCE_MARK,
    P.HRM_LEAVE_VIEW,
    P.HRM_LEAVE_APPLY,
    P.HRM_LEAVE_APPROVE,
    P.HRM_PAYSLIP_VIEW,
    P.LOAN_FORM_VIEW,
    P.LOAN_FORM_APPROVE,
    P.ALERT_VIEW,
    P.ALERT_CREATE,
    P.REPORT_VIEW,
    ...ALL_APP_MODULES,
    ...TEAM_APP_PERMISSIONS,
  ],
  BRANCH_MANAGER: [
    ...OVERSIGHT_PERMISSIONS,
    P.HRM_ATTENDANCE_MARK,
    P.HRM_ATTENDANCE_EDIT,
    P.DIALER_QUEUE_VIEW,
    P.LOAN_FORM_APPROVE,
  ],
  AREA_HEAD: [...OVERSIGHT_PERMISSIONS],
  REGIONAL_HEAD: [...OVERSIGHT_PERMISSIONS],
  BUSINESS_HEAD: [
    ...OVERSIGHT_PERMISSIONS,
    P.LEAD_EXPORT,
    P.ALERT_BROADCAST,
    P.REPORT_EXPORT,
    P.HRM_ATTENDANCE_EXPORT,
  ],
};

export const DEFAULT_ORG_ROLE_PERMISSIONS: Record<OrgRole, PermissionKey[]> = Object.fromEntries(
  (Object.keys(ROLE_PERMISSIONS_BASE) as OrgRole[]).map((role) => [
    role,
    [
      ...new Set([
        ...ROLE_PERMISSIONS_BASE[role],
        ...ROLE_PERMISSIONS_DETAILED[role],
        ...APP_BASELINE_PERMISSIONS,
      ]),
    ],
  ]),
) as Record<OrgRole, PermissionKey[]>;

export const EMPLOYMENT_TYPES = ['INTERNAL', 'CONTRACT'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
/** A role can be limited to one employment type, or serve both. */
export const ROLE_EMPLOYMENT_TYPES = ['ANY', ...EMPLOYMENT_TYPES] as const;
export type RoleEmploymentType = (typeof ROLE_EMPLOYMENT_TYPES)[number];

/** Contract staff never get payroll, payslip or offer-letter access by default. */
export const CONTRACT_EXCLUDED_PERMISSIONS: PermissionKey[] = [
  P.HRM_PAYROLL_VIEW,
  P.HRM_PAYROLL_MANAGE,
  P.HRM_PAYSLIP_VIEW,
  P.HRM_OFFER_LETTER_VIEW,
  P.HRM_OFFER_LETTER_CREATE,
  P.HRM_OFFER_LETTER_SEND,
  P.HRM_OFFER_LETTER_REVOKE,
];

/** Default permissions for a new login: role defaults minus anything Contract staff don't get. */
export function defaultPermissionsFor(
  orgRole: OrgRole,
  employmentType: EmploymentType = 'INTERNAL',
): PermissionKey[] {
  const base = DEFAULT_ORG_ROLE_PERMISSIONS[orgRole];
  if (employmentType !== 'CONTRACT') return [...base];
  const excluded = new Set<string>(CONTRACT_EXCLUDED_PERMISSIONS);
  return base.filter((key) => !excluded.has(key));
}

/**
 * Only Acquisition Managers come in Internal (MZ) and Contract (MC) variants, and each variant is
 * its own role with its own permissions. Every other level is internal staff.
 */
export function allowedRoleEmploymentTypes(orgRole: string): RoleEmploymentType[] {
  return orgRole === 'ACQUISITION_MANAGER' ? ['INTERNAL', 'CONTRACT'] : ['ANY', 'INTERNAL'];
}

/**
 * Old coarse keys that were split into detailed ones. Anyone holding the old key keeps the
 * behaviour they had (backward compatibility); the new keys let a Superadmin tighten it later.
 */
export const LEGACY_PERMISSION_EXPANSION: Record<string, PermissionKey[]> = {
  [P.COMPANY_MANAGE]: [P.COMPANY_CREATE, P.COMPANY_UPDATE, P.COMPANY_DELETE, P.COMPANY_IMPORT],
  [P.REVIEW_MANAGE]: [P.REVIEW_APPROVE, P.REVIEW_DELETE],
  [P.HRM_LEAVE_MANAGE]: [P.HRM_LEAVE_APPROVE],
  [P.HRM_LEAVE_VIEW]: [P.HRM_LEAVE_APPLY],
  [P.HRM_ATTENDANCE_VIEW]: [P.HRM_ATTENDANCE_MARK],
  [P.HRM_ATTENDANCE_MANAGE]: [P.HRM_ATTENDANCE_EDIT, P.HRM_ATTENDANCE_EXPORT],
  [P.HRM_EMPLOYEE_VIEW]: [P.HRM_PAYROLL_VIEW, P.HRM_PAYSLIP_VIEW],
  [P.LEAD_VIEW]: [P.LEAD_FOLLOWUP_VIEW],
  [P.LEAD_UPDATE]: [P.LEAD_FOLLOWUP_CREATE],
  [P.ROLE_MANAGE]: [P.ROLE_CREATE, P.ROLE_UPDATE, P.ROLE_DELETE],
};

/** Adds the detailed keys implied by any legacy key (never removes anything). */
export function expandLegacyPermissions(permissions: readonly string[]): string[] {
  const result = new Set(permissions);
  for (const permission of permissions) {
    for (const extra of LEGACY_PERMISSION_EXPANSION[permission] ?? []) {
      result.add(extra);
    }
  }
  return [...result];
}

type Actor = {
  roleKeys?: string[] | null;
  permissions?: string[] | null;
  employeeId?: string | null;
};

/**
 * Who may change a lead's status: needs `lead.status.update` AND must be the lead's assignee.
 * Superadmin may always override (they have no employee record).
 */
export function canChangeLeadStatus(actor: Actor, assignedEmployeeId?: string | null): boolean {
  if (isSuperAdmin(actor.roleKeys)) return true;
  if (!actor.permissions?.includes(PERMISSIONS.LEAD_STATUS_UPDATE)) return false;
  return Boolean(actor.employeeId && assignedEmployeeId && actor.employeeId === assignedEmployeeId);
}

/** Leave decisions need `hrm.leave.approve` and may never be self-approved. */
export function canDecideLeave(actor: Actor, leaveEmployeeId: string): boolean {
  if (isSuperAdmin(actor.roleKeys)) return true;
  if (!actor.permissions?.includes(PERMISSIONS.HRM_LEAVE_APPROVE)) return false;
  return !actor.employeeId || actor.employeeId !== leaveEmployeeId;
}

export type AuthClient = 'admin' | 'app';

export function isSuperAdmin(roleKeys: string[] | undefined | null): boolean {
  return Boolean(roleKeys?.includes(ROLE_KEYS.TENANT_OWNER) || roleKeys?.includes(ROLE_KEYS.TENANT_ADMIN));
}

/** Superadmin has every permission, always (not just what is stored on the user). */
export function effectivePermissions(input: {
  roleKeys?: string[] | null;
  permissions?: string[] | null;
}): string[] {
  if (isSuperAdmin(input.roleKeys)) {
    return Object.values(PERMISSIONS);
  }
  return [...(input.permissions ?? [])];
}

/** Superadmin, or any user the Superadmin granted `admin.panel.access`. */
export function canAccessAdminPanel(input: {
  roleKeys?: string[] | null;
  orgRole?: string | null;
  permissions?: string[] | null;
}): boolean {
  return (
    isSuperAdmin(input.roleKeys) ||
    Boolean(input.permissions?.includes(PERMISSIONS.ADMIN_PANEL_ACCESS))
  );
}

export function canAccessApp(input: {
  roleKeys?: string[] | null;
  orgRole?: string | null;
  employeeId?: string | null;
}): boolean {
  if (normalizeOrgRole(input.orgRole)) {
    return true;
  }
  return Boolean(input.employeeId) && !isSuperAdmin(input.roleKeys);
}
