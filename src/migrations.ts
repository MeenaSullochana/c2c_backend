import { MigrationModel, UserModel } from './models';
import { EmployeeModel, HrmRoleModel } from './models-business';
import {
  APP_BASELINE_PERMISSIONS,
  CONTRACT_EXCLUDED_PERMISSIONS,
  DEFAULT_ORG_ROLE_PERMISSIONS,
  defaultPermissionsFor,
  PERMISSIONS,
  ROLE_KEYS,
  TEAM_APP_PERMISSIONS,
  expandLegacyPermissions,
  normalizeOrgRole,
} from './shared';

const COMPANY_REVIEW_PERMISSIONS = '2026-12-company-review-app-permissions';
const PERMISSION_CATALOGUE_V1 = '2026-12-permission-catalogue-v1';
const ACQUISITION_CONTRACT_ROLE = '2026-12-acquisition-contract-role-v1';
const TEAM_APP_ACCESS = '2026-12-team-app-access-v1';

/** Keys that existed before the detailed catalogue (order of PERMISSIONS: legacy keys come first). */
const ALL_PERMISSION_KEYS = Object.values(PERMISSIONS) as string[];
const PRE_CATALOGUE_KEYS = new Set(
  ALL_PERMISSION_KEYS.slice(0, ALL_PERMISSION_KEYS.indexOf(PERMISSIONS.REVIEW_MANAGE) + 1),
);

/**
 * One-time data migrations, run at startup. Each is recorded in the `migrations` collection so a
 * Superadmin who later removes a permission from someone does not get it re-added on restart.
 */
export async function runMigrations(): Promise<void> {
  await applyOnce(COMPANY_REVIEW_PERMISSIONS, async () => {
    // Existing field roles and their logins get company-category + review access in the app.
    await HrmRoleModel.updateMany(
      {},
      { $addToSet: { permissions: { $each: APP_BASELINE_PERMISSIONS } } },
    );
    await UserModel.updateMany(
      {
        employeeId: { $exists: true, $ne: null },
        roleKeys: { $nin: [ROLE_KEYS.TENANT_OWNER, ROLE_KEYS.TENANT_ADMIN] },
      },
      { $addToSet: { permissions: { $each: APP_BASELINE_PERMISSIONS } } },
    );
  });

  await applyOnce(PERMISSION_CATALOGUE_V1, migrateToPermissionCatalogue);
  await applyOnce(ACQUISITION_CONTRACT_ROLE, migrateAcquisitionContractRole);
  await applyOnce(TEAM_APP_ACCESS, migrateTeamAppAccess);
}

/** "My team" in the app for everyone who has people under them (every role except Acquisition). */
async function migrateTeamAppAccess(): Promise<void> {
  const managerRoles = ['SALES_MANAGER', 'BRANCH_MANAGER', 'AREA_HEAD', 'REGIONAL_HEAD', 'BUSINESS_HEAD'];
  await HrmRoleModel.updateMany(
    { orgRole: { $in: managerRoles } },
    { $addToSet: { permissions: { $each: TEAM_APP_PERMISSIONS } } },
  );
  const employees = await EmployeeModel.find({ orgRole: { $in: managerRoles } })
    .select('_id')
    .lean()
    .exec();
  await UserModel.updateMany(
    { employeeId: { $in: employees.map((row) => row._id) } },
    { $addToSet: { permissions: { $each: TEAM_APP_PERMISSIONS } } },
  );
}

/**
 * Acquisition Managers come in two flavours. Each tenant gets a Contract role (no payroll, payslip
 * or offer-letter access); existing Contract employees move onto it, and the original role
 * becomes the Internal one.
 */
async function migrateAcquisitionContractRole(): Promise<void> {
  const ACQ = 'ACQUISITION_MANAGER';
  const tenantIds = await HrmRoleModel.distinct('tenantId', { orgRole: ACQ }).exec();
  for (const tenantId of tenantIds) {
    const base = await HrmRoleModel.findOne({ tenantId, orgRole: ACQ }).sort({ createdAt: 1 }).lean().exec();
    let contract = await HrmRoleModel.findOne({ tenantId, orgRole: ACQ, employmentType: 'CONTRACT' }).exec();
    if (!contract) {
      try {
        contract = await HrmRoleModel.create({
          tenantId,
          name: 'Acquisition Manager - Contract',
          key: 'acquisition-manager-contract',
          description: 'Contract Acquisition Manager (no payroll, payslip or offer letter access)',
          minAge: base?.minAge ?? 18,
          orgRole: ACQ,
          permissions: defaultPermissionsFor(ACQ, 'CONTRACT'),
          employmentType: 'CONTRACT',
        });
      } catch (error) {
        if (!(typeof error === 'object' && error && 'code' in error && error.code === 11000)) throw error;
        contract = await HrmRoleModel.findOne({ tenantId, key: 'acquisition-manager-contract' }).exec();
      }
    }
    if (!contract) continue;

    const contractEmployees = await EmployeeModel.find({ tenantId, orgRole: ACQ, employmentType: 'CONTRACT' })
      .select('_id')
      .lean()
      .exec();
    const ids = contractEmployees.map((row) => row._id);
    if (ids.length > 0) {
      await EmployeeModel.updateMany({ _id: { $in: ids } }, { $set: { roleId: contract._id } });
      await UserModel.updateMany(
        { tenantId, employeeId: { $in: ids } },
        { $pull: { permissions: { $in: CONTRACT_EXCLUDED_PERMISSIONS } } },
      );
    }
    await HrmRoleModel.updateMany(
      { tenantId, orgRole: ACQ, _id: { $ne: contract._id }, employmentType: { $in: [null, 'ANY'] } },
      { $set: { employmentType: 'INTERNAL' } },
    );
  }
}

/**
 * Detailed permission catalogue:
 *  - anyone holding an old coarse key keeps the behaviour (new keys implied by it are added);
 *  - roles/logins also receive the NEW default keys of their org role (e.g. app modules,
 *    `lead.status.update` for Acquisition Managers). Pre-existing keys are never re-added, so
 *    anything a Superadmin removed earlier stays removed.
 */
async function migrateToPermissionCatalogue(): Promise<void> {
  const newDefaultsFor = (orgRole: string | undefined | null): string[] => {
    const normalized = normalizeOrgRole(orgRole);
    if (!normalized) return [];
    return DEFAULT_ORG_ROLE_PERMISSIONS[normalized].filter((key) => !PRE_CATALOGUE_KEYS.has(key));
  };

  const roles = await HrmRoleModel.find({}).select('_id permissions orgRole').lean().exec();
  for (const role of roles) {
    const next = new Set([
      ...expandLegacyPermissions(role.permissions ?? []),
      ...newDefaultsFor(role.orgRole),
    ]);
    await HrmRoleModel.updateOne({ _id: role._id }, { $set: { permissions: [...next] } });
  }

  const users = await UserModel.find({
    employeeId: { $exists: true, $ne: null },
    roleKeys: { $nin: [ROLE_KEYS.TENANT_OWNER, ROLE_KEYS.TENANT_ADMIN] },
  })
    .select('_id permissions employeeId')
    .lean()
    .exec();
  const employees = await EmployeeModel.find({ _id: { $in: users.map((user) => user.employeeId) } })
    .select('_id orgRole')
    .lean()
    .exec();
  const orgRoleByEmployee = new Map(employees.map((employee) => [String(employee._id), String(employee.orgRole)]));

  for (const user of users) {
    const orgRole = orgRoleByEmployee.get(String(user.employeeId));
    const next = new Set([
      ...expandLegacyPermissions(user.permissions ?? []),
      ...newDefaultsFor(orgRole),
    ]);
    await UserModel.updateOne({ _id: user._id }, { $set: { permissions: [...next] } });
  }
}

async function applyOnce(name: string, apply: () => Promise<void>): Promise<void> {
  if (await MigrationModel.exists({ name })) {
    return;
  }
  await apply();
  try {
    await MigrationModel.create({ name });
  } catch (error) {
    // Another instance finished first; the updates above are idempotent.
    if (!(typeof error === 'object' && error && 'code' in error && error.code === 11000)) {
      throw error;
    }
  }
  console.log(JSON.stringify({ level: 'info', message: 'migration.applied', name }));
}
