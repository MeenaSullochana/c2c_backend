import type mongoose from 'mongoose';
import { UserModel } from './models';
import { EmployeeModel, HrmRoleModel } from './models-business';
import { defaultPermissionsFor } from './shared';

const ACQ = 'ACQUISITION_MANAGER';
export const ACQ_INTERNAL_KEY = 'acquisition-manager';
export const ACQ_CONTRACT_KEY = 'acquisition-manager-contract';

type RoleRow = { _id: mongoose.Types.ObjectId; permissions: string[]; employmentType?: string | null };

/**
 * Every tenant that uses Acquisition Managers gets two separate roles, "Internal" and "Contract",
 * each with its own permissions. Employees are moved onto the role matching their employment type,
 * and their logins follow the role (only the difference is applied, so personal extras stay).
 */
export async function ensureAcquisitionRoleVariants(tenantId: mongoose.Types.ObjectId): Promise<void> {
  const acqRoles = await HrmRoleModel.find({ tenantId, orgRole: ACQ }).sort({ createdAt: 1 }).exec();
  if (acqRoles.length === 0) return;

  for (const role of acqRoles) {
    if (role.employmentType === 'ANY' || !role.employmentType) {
      role.employmentType = 'INTERNAL';
      if (role.name === 'Acquisition Manager') role.name = 'Acquisition Manager - Internal';
      await role.save();
    }
  }
  const internal = acqRoles.find((role) => role.employmentType === 'INTERNAL') ?? null;
  let contract = acqRoles.find((role) => role.employmentType === 'CONTRACT') ?? null;
  if (!contract) {
    try {
      contract = await HrmRoleModel.create({
        tenantId,
        name: 'Acquisition Manager - Contract',
        key: ACQ_CONTRACT_KEY,
        description: 'Contract (MC) Acquisition Managers. Separate permissions from Internal.',
        minAge: internal?.minAge ?? 18,
        orgRole: ACQ,
        permissions: defaultPermissionsFor(ACQ, 'CONTRACT'),
        employmentType: 'CONTRACT',
      });
    } catch (error) {
      if (!(typeof error === 'object' && error && 'code' in error && error.code === 11000)) throw error;
      contract = await HrmRoleModel.findOne({ tenantId, key: ACQ_CONTRACT_KEY }).exec();
      if (contract && contract.employmentType !== 'CONTRACT') {
        contract.employmentType = 'CONTRACT';
        await contract.save();
      }
    }
  }

  if (contract) await moveMismatched(tenantId, 'CONTRACT', contract);
  if (internal) await moveMismatched(tenantId, 'INTERNAL', internal);
}

/** Employees of `employmentType` holding a role of the other type move to `target`. */
async function moveMismatched(tenantId: mongoose.Types.ObjectId, employmentType: string, target: RoleRow) {
  const wrongRoles = await HrmRoleModel.find({
    tenantId,
    orgRole: ACQ,
    _id: { $ne: target._id },
    employmentType: { $ne: employmentType },
  })
    .select('_id permissions')
    .lean()
    .exec();
  const targetPermissions = new Set(target.permissions);

  for (const from of wrongRoles) {
    const employees = await EmployeeModel.find({ tenantId, orgRole: ACQ, employmentType, roleId: from._id })
      .select('_id')
      .lean()
      .exec();
    if (employees.length === 0) continue;
    const ids = employees.map((row) => row._id);
    await EmployeeModel.updateMany({ _id: { $in: ids } }, { $set: { roleId: target._id } }).exec();

    const fromPermissions = new Set(from.permissions ?? []);
    const removed = [...fromPermissions].filter((key) => !targetPermissions.has(key));
    const added = [...targetPermissions].filter((key) => !fromPermissions.has(key));
    const filter = { tenantId, employeeId: { $in: ids } };
    if (removed.length) await UserModel.updateMany(filter, { $pull: { permissions: { $in: removed } } }).exec();
    if (added.length) await UserModel.updateMany(filter, { $addToSet: { permissions: { $each: added } } }).exec();
  }
}
