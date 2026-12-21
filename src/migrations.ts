import { MigrationModel, UserModel } from './models';
import { HrmRoleModel } from './models-business';
import { APP_BASELINE_PERMISSIONS, ROLE_KEYS } from './shared';

const COMPANY_REVIEW_PERMISSIONS = '2026-12-company-review-app-permissions';

/**
 * One-time data migrations, run at startup. Each is recorded in the `migrations` collection so a
 * Superadmin who later removes a permission from someone does not get it re-added on restart.
 */
export async function runMigrations(): Promise<void> {
  if (await MigrationModel.exists({ name: COMPANY_REVIEW_PERMISSIONS })) {
    return;
  }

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

  try {
    await MigrationModel.create({ name: COMPANY_REVIEW_PERMISSIONS });
  } catch (error) {
    // Another instance finished first; the updates above are idempotent.
    if (!(typeof error === 'object' && error && 'code' in error && error.code === 11000)) {
      throw error;
    }
  }
  console.log(JSON.stringify({ level: 'info', message: 'migration.applied', name: COMPANY_REVIEW_PERMISSIONS }));
}
