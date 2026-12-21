import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_ORG_ROLE_PERMISSIONS,
  ORG_ROLES,
  PERMISSIONS,
  ROLE_KEYS,
  canAccessAdminPanel,
  effectivePermissions,
} from './shared';

describe('superadmin permissions', () => {
  it('superadmin always has every permission, even if stored permissions are stale', () => {
    const stored = [PERMISSIONS.TENANT_VIEW];
    const effective = effectivePermissions({ roleKeys: [ROLE_KEYS.TENANT_OWNER], permissions: stored });
    assert.deepEqual([...effective].sort(), Object.values(PERMISSIONS).sort());
    assert.ok(effective.includes(PERMISSIONS.COMPANY_MANAGE));
    assert.ok(effective.includes(PERMISSIONS.REVIEW_MANAGE));
  });

  it('members only get what was assigned to them', () => {
    const effective = effectivePermissions({
      roleKeys: [ROLE_KEYS.TENANT_MEMBER],
      permissions: [PERMISSIONS.LEAD_VIEW],
    });
    assert.deepEqual(effective, [PERMISSIONS.LEAD_VIEW]);
  });
});

describe('admin panel access delegation', () => {
  it('superadmin can always sign in to the admin panel', () => {
    assert.equal(canAccessAdminPanel({ roleKeys: [ROLE_KEYS.TENANT_OWNER], permissions: [] }), true);
  });

  it('a member without admin.panel.access cannot', () => {
    assert.equal(
      canAccessAdminPanel({ roleKeys: [ROLE_KEYS.TENANT_MEMBER], permissions: [PERMISSIONS.LEAD_VIEW] }),
      false,
    );
  });

  it('a member granted admin.panel.access can', () => {
    assert.equal(
      canAccessAdminPanel({
        roleKeys: [ROLE_KEYS.TENANT_MEMBER],
        orgRole: 'BRANCH_MANAGER',
        permissions: [PERMISSIONS.ADMIN_PANEL_ACCESS, PERMISSIONS.COMPANY_MANAGE],
      }),
      true,
    );
  });
});

describe('field role defaults', () => {
  it('every field role can view company categories and submit reviews in the app', () => {
    for (const role of ORG_ROLES) {
      const perms = DEFAULT_ORG_ROLE_PERMISSIONS[role];
      assert.ok(perms.includes(PERMISSIONS.COMPANY_VIEW), `${role} missing company.view`);
      assert.ok(perms.includes(PERMISSIONS.REVIEW_SUBMIT), `${role} missing review.submit`);
    }
  });

  it('no field role gets admin or management permissions by default', () => {
    for (const role of ORG_ROLES) {
      const perms = DEFAULT_ORG_ROLE_PERMISSIONS[role];
      assert.ok(!perms.includes(PERMISSIONS.ADMIN_PANEL_ACCESS));
      assert.ok(!perms.includes(PERMISSIONS.COMPANY_MANAGE));
      assert.ok(!perms.includes(PERMISSIONS.REVIEW_MANAGE));
    }
  });
});
