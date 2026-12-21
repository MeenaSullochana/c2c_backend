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

/** Every field role can browse company categories and submit Google reviews from the app. */
export const APP_BASELINE_PERMISSIONS: PermissionKey[] = [
  PERMISSIONS.COMPANY_VIEW,
  PERMISSIONS.REVIEW_SUBMIT,
];

export const DEFAULT_ORG_ROLE_PERMISSIONS: Record<OrgRole, PermissionKey[]> = Object.fromEntries(
  (Object.keys(ROLE_PERMISSIONS_BASE) as OrgRole[]).map((role) => [
    role,
    [...new Set([...ROLE_PERMISSIONS_BASE[role], ...APP_BASELINE_PERMISSIONS])],
  ]),
) as Record<OrgRole, PermissionKey[]>;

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
