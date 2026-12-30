import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_ORG_ROLE_PERMISSIONS,
  defaultPermissionsFor,
  LEGACY_PERMISSION_EXPANSION,
  ORG_ROLES,
  PERMISSIONS,
  ROLE_KEYS,
  allowedRoleEmploymentTypes,
  canChangeLeadStatus,
  canDecideLeave,
  expandLegacyPermissions,
} from './shared';

const allKeys = new Set<string>(Object.values(PERMISSIONS));

describe('permission catalogue', () => {
  it('has unique, well-formed keys', () => {
    const values = Object.values(PERMISSIONS);
    assert.equal(new Set(values).size, values.length);
    for (const value of values) {
      assert.match(value, /^[a-z_]+(\.[a-z_]+){1,2}$/);
    }
  });

  it('only references known permissions in role defaults and legacy expansion', () => {
    for (const role of ORG_ROLES) {
      for (const key of DEFAULT_ORG_ROLE_PERMISSIONS[role]) {
        assert.ok(allKeys.has(key), `${role} default ${key} is unknown`);
      }
    }
    for (const [legacy, extra] of Object.entries(LEGACY_PERMISSION_EXPANSION)) {
      assert.ok(allKeys.has(legacy));
      for (const key of extra) assert.ok(allKeys.has(key));
    }
  });

  it('gives lead.status.update to Acquisition Manager only', () => {
    for (const role of ORG_ROLES) {
      const has = DEFAULT_ORG_ROLE_PERMISSIONS[role].includes(PERMISSIONS.LEAD_STATUS_UPDATE);
      assert.equal(has, role === 'ACQUISITION_MANAGER', role);
    }
  });

  it('lets managers assign leads but not Acquisition Managers', () => {
    assert.ok(!DEFAULT_ORG_ROLE_PERMISSIONS.ACQUISITION_MANAGER.includes(PERMISSIONS.LEAD_ASSIGN));
    for (const role of ORG_ROLES.filter((item) => item !== 'ACQUISITION_MANAGER')) {
      assert.ok(DEFAULT_ORG_ROLE_PERMISSIONS[role].includes(PERMISSIONS.LEAD_ASSIGN), role);
    }
  });

  it('every field role can enter the app; no field role gets admin or role management', () => {
    for (const role of ORG_ROLES) {
      const perms = DEFAULT_ORG_ROLE_PERMISSIONS[role];
      assert.ok(perms.includes(PERMISSIONS.APP_ACCESS), role);
      assert.ok(!perms.includes(PERMISSIONS.ADMIN_PANEL_ACCESS), role);
      assert.ok(!perms.includes(PERMISSIONS.ROLE_UPDATE), role);
      assert.ok(!perms.includes(PERMISSIONS.COMPANY_IMPORT), role);
    }
  });

  it('expands legacy keys without removing anything', () => {
    const next = expandLegacyPermissions([PERMISSIONS.COMPANY_MANAGE, PERMISSIONS.HRM_LEAVE_MANAGE]);
    assert.ok(next.includes(PERMISSIONS.COMPANY_MANAGE));
    assert.ok(next.includes(PERMISSIONS.COMPANY_IMPORT));
    assert.ok(next.includes(PERMISSIONS.COMPANY_DELETE));
    assert.ok(next.includes(PERMISSIONS.HRM_LEAVE_APPROVE));
    assert.deepEqual(expandLegacyPermissions([]), []);
  });
});

describe('lead status policy', () => {
  const acquisition = {
    roleKeys: [] as string[],
    permissions: [PERMISSIONS.LEAD_STATUS_UPDATE],
    employeeId: 'emp-1',
  };

  it('allows the assigned Acquisition Manager', () => {
    assert.equal(canChangeLeadStatus(acquisition, 'emp-1'), true);
  });

  it('blocks another employee, an unassigned lead, and users without the permission', () => {
    assert.equal(canChangeLeadStatus(acquisition, 'emp-2'), false);
    assert.equal(canChangeLeadStatus(acquisition, null), false);
    assert.equal(
      canChangeLeadStatus({ ...acquisition, permissions: [PERMISSIONS.LEAD_UPDATE] }, 'emp-1'),
      false,
    );
  });

  it('lets Superadmin override', () => {
    assert.equal(canChangeLeadStatus({ roleKeys: [ROLE_KEYS.TENANT_OWNER] }, 'emp-9'), true);
  });
});

describe('leave decision policy', () => {
  const manager = { roleKeys: [] as string[], permissions: [PERMISSIONS.HRM_LEAVE_APPROVE], employeeId: 'mgr' };

  it('requires hrm.leave.approve', () => {
    assert.equal(canDecideLeave({ ...manager, permissions: [] }, 'emp-1'), false);
    assert.equal(canDecideLeave(manager, 'emp-1'), true);
  });

  it('never allows approving your own leave', () => {
    assert.equal(canDecideLeave(manager, 'mgr'), false);
  });
});

describe('module defaults and contract variant', () => {
  it('lets Acquisition Managers use the dialer and loan forms, and managers approve loan forms', () => {
    const acq = defaultPermissionsFor('ACQUISITION_MANAGER', 'INTERNAL');
    assert.ok(acq.includes(PERMISSIONS.DIALER_USE));
    assert.ok(acq.includes(PERMISSIONS.LOAN_FORM_CREATE));
    assert.ok(acq.includes(PERMISSIONS.APP_MODULE_DIALER));
    assert.ok(!acq.includes(PERMISSIONS.LOAN_FORM_APPROVE));
    assert.ok(defaultPermissionsFor('BRANCH_MANAGER', 'INTERNAL').includes(PERMISSIONS.LOAN_FORM_APPROVE));
  });

  it('keeps payroll, payslip and offer-letter access away from Contract acquisition staff', () => {
    const contract = defaultPermissionsFor('ACQUISITION_MANAGER', 'CONTRACT');
    for (const key of [
      PERMISSIONS.HRM_PAYROLL_VIEW,
      PERMISSIONS.HRM_PAYSLIP_VIEW,
      PERMISSIONS.HRM_OFFER_LETTER_VIEW,
    ]) {
      assert.ok(!contract.includes(key), key);
    }
    assert.ok(contract.includes(PERMISSIONS.LEAD_STATUS_UPDATE));
  });
});

describe('acquisition internal / contract roles', () => {
  it('acquisition roles are Internal or Contract, never shared', () => {
    assert.deepEqual(allowedRoleEmploymentTypes('ACQUISITION_MANAGER'), ['INTERNAL', 'CONTRACT']);
  });

  it('contract-only roles exist only for acquisition', () => {
    for (const orgRole of ORG_ROLES) {
      if (orgRole === 'ACQUISITION_MANAGER') continue;
      assert.ok(!allowedRoleEmploymentTypes(orgRole).includes('CONTRACT'), orgRole);
    }
  });
});

describe('my team (app)', () => {
  it('gives every manager role the team screen but never the Acquisition Manager', () => {
    for (const role of ['SALES_MANAGER', 'BRANCH_MANAGER', 'AREA_HEAD', 'REGIONAL_HEAD', 'BUSINESS_HEAD'] as const) {
      const keys = DEFAULT_ORG_ROLE_PERMISSIONS[role] as string[];
      for (const key of [
        PERMISSIONS.APP_MODULE_TEAM,
        PERMISSIONS.TEAM_VIEW,
        PERMISSIONS.TEAM_PERFORMANCE_VIEW,
        PERMISSIONS.HRM_EMPLOYEE_VIEW,
      ]) {
        assert.ok(keys.includes(key), `${role} lacks ${key}`);
      }
    }
    const acq = DEFAULT_ORG_ROLE_PERMISSIONS.ACQUISITION_MANAGER as string[];
    assert.ok(!acq.includes(PERMISSIONS.APP_MODULE_TEAM));
    assert.ok(!acq.includes(PERMISSIONS.TEAM_VIEW));
  });
});
