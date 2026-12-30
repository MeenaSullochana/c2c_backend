import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import {
  DEFAULT_ORG_ROLE_PERMISSIONS,
  ORG_ROLE_LABELS,
  ORG_ROLE_SCOPE,
  ORG_ROLES,
  ROLE_KEYS,
  TENANT_OWNER_PERMISSIONS,
  type OrgRole,
} from './shared';
import { connectDb } from './db';
import { ensureAcquisitionRoleVariants } from './role-variants';
import { AuditLogModel, RefreshTokenModel, TenantModel, UserModel } from './models';
import {
  AnnouncementModel,
  AttendanceModel,
  BankModel,
  BranchModel,
  CityModel,
  CountryModel,
  DepartmentModel,
  DesignationModel,
  EmployeeModel,
  EnquiryModel,
  LeadFollowUpModel,
  LeadModel,
  LeaveRequestModel,
  LeaveTypeModel,
  HrmRoleModel,
  PayslipModel,
  StateModel,
  WorkHistoryModel,
} from './models-business';

const DEMO_PASSWORD = 'Password123!';
type Id = mongoose.Types.ObjectId;

const ROLE_DESCRIPTIONS: Record<OrgRole, string> = {
  BUSINESS_HEAD: 'Company-wide business head (app)',
  REGIONAL_HEAD: 'State / regional head (app)',
  AREA_HEAD: 'City / area head (app)',
  BRANCH_MANAGER: 'Owns one branch (app)',
  SALES_MANAGER: 'Sales desk under a branch (app)',
  ACQUISITION_MANAGER: 'Field acquisition — own leads (app)',
};

const BRANCHES = [
  { code: 'VDP', name: 'Vadapalani', city: 'Chennai', state: 'TN', address: 'Vadapalani Main Road' },
  { code: 'ASH', name: 'Ashok Nagar', city: 'Chennai', state: 'TN', address: '10th Avenue' },
  { code: 'DGL', name: 'Dindigul Main', city: 'Dindigul', state: 'TN', address: 'Salai Road' },
  { code: 'CBE', name: 'Coimbatore Central', city: 'Coimbatore', state: 'TN', address: 'DB Road' },
  { code: 'VJA', name: 'Vijayawada Sales', city: 'Vijayawada', state: 'AP', address: 'MG Road' },
  { code: 'BLR', name: 'Bengaluru Sales', city: 'Bengaluru', state: 'KA', address: 'MG Road' },
] as const;

async function wipeAllData() {
  const collections = [
    TenantModel,
    UserModel,
    RefreshTokenModel,
    AuditLogModel,
    CountryModel,
    StateModel,
    CityModel,
    BranchModel,
    DepartmentModel,
    DesignationModel,
    HrmRoleModel,
    EmployeeModel,
    LeaveTypeModel,
    LeaveRequestModel,
    AttendanceModel,
    LeadModel,
    LeadFollowUpModel,
    PayslipModel,
    WorkHistoryModel,
    BankModel,
    EnquiryModel,
    AnnouncementModel,
  ];
  for (const model of collections) {
    await (model as { deleteMany(filter: Record<string, never>): Promise<unknown> }).deleteMany({});
  }
  console.log('Cleared all collections');
}

async function createLoginUser(input: {
  tenantId: Id;
  email: string;
  firstName: string;
  lastName: string;
  orgRole: OrgRole;
  employeeId: Id;
  passwordHash: string;
}) {
  await UserModel.create({
    tenantId: input.tenantId,
    email: input.email,
    firstName: input.firstName,
    lastName: input.lastName,
    roleKeys: [ROLE_KEYS.TENANT_MEMBER],
    permissions: [...DEFAULT_ORG_ROLE_PERMISSIONS[input.orgRole]],
    accessScope: ORG_ROLE_SCOPE[input.orgRole],
    employeeId: input.employeeId,
    status: 'ACTIVE',
    locale: 'en',
    passwordHash: input.passwordHash,
  });
}

async function createEmployee(input: {
  tenantId: Id;
  code: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  branchId: Id;
  departmentId: Id;
  designationId: Id;
  orgRole: OrgRole;
  roleId: Id;
  managerId?: Id;
  supervisorId?: Id;
  scopeStateId?: Id;
  scopeCityId?: Id;
}) {
  return EmployeeModel.create({
    tenantId: input.tenantId,
    employeeCode: input.code,
    firstName: input.firstName,
    lastName: input.lastName,
    email: input.email,
    phone: input.phone,
    branchId: input.branchId,
    departmentId: input.departmentId,
    designationId: input.designationId,
    orgRole: input.orgRole,
    roleId: input.roleId,
    managerId: input.managerId,
    supervisorId: input.supervisorId,
    scopeStateId: input.scopeStateId,
    scopeCityId: input.scopeCityId,
    joiningDate: new Date('2024-01-15'),
    dateOfBirth: new Date('1990-06-01'),
    status: 'ACTIVE',
  });
}

async function main() {
  await connectDb();
  console.log('Connected to MongoDB database c2c');
  await wipeAllData();

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const tenant = await TenantModel.create({
    name: 'MoneyZone',
    slug: 'acme-hr',
    status: 'ACTIVE',
    locale: 'en',
    brandName: 'MoneyZone',
    tagline: 'Financial Services',
    logoUrl: '/moneyzone-logo.png',
    supportEmail: 'hello@moneyzone.test',
    supportPhone: '+91 44 4000 1200',
    address: 'Chennai HQ',
  });

  await UserModel.create({
    tenantId: tenant._id,
    email: 'owner@acme.test',
    firstName: 'Super',
    lastName: 'Admin',
    roleKeys: [ROLE_KEYS.TENANT_OWNER],
    permissions: [...TENANT_OWNER_PERMISSIONS],
    accessScope: 'ALL',
    status: 'ACTIVE',
    locale: 'en',
    passwordHash,
  });

  const india = await CountryModel.create({
    tenantId: tenant._id,
    code: 'IN',
    name: 'India',
    status: 'ACTIVE',
  });

  const stateDocs = {
    TN: await StateModel.create({
      tenantId: tenant._id,
      countryId: india._id,
      code: 'TN',
      name: 'Tamil Nadu',
      status: 'ACTIVE',
    }),
    AP: await StateModel.create({
      tenantId: tenant._id,
      countryId: india._id,
      code: 'AP',
      name: 'Andhra Pradesh',
      status: 'ACTIVE',
    }),
    KA: await StateModel.create({
      tenantId: tenant._id,
      countryId: india._id,
      code: 'KA',
      name: 'Karnataka',
      status: 'ACTIVE',
    }),
  };

  const cityNames = [...new Set(BRANCHES.map((b) => b.city))];
  const cityDocs = new Map<string, { _id: Id; stateCode: keyof typeof stateDocs }>();
  for (const cityName of cityNames) {
    const branchMeta = BRANCHES.find((b) => b.city === cityName)!;
    const state = stateDocs[branchMeta.state];
    const city = await CityModel.create({
      tenantId: tenant._id,
      stateId: state._id,
      name: cityName,
      status: 'ACTIVE',
    });
    cityDocs.set(cityName, { _id: city._id as Id, stateCode: branchMeta.state });
  }

  const branchDocs: Array<{
    code: string;
    name: string;
    branchId: Id;
    cityId: Id;
    stateId: Id;
    stateCode: keyof typeof stateDocs;
    cityName: string;
  }> = [];

  for (const item of BRANCHES) {
    const city = cityDocs.get(item.city)!;
    const state = stateDocs[item.state];
    const branch = await BranchModel.create({
      tenantId: tenant._id,
      cityId: city._id,
      code: item.code,
      name: item.name,
      address: item.address,
      status: 'ACTIVE',
    });
    branchDocs.push({
      code: item.code,
      name: item.name,
      branchId: branch._id as Id,
      cityId: city._id,
      stateId: state._id as Id,
      stateCode: item.state,
      cityName: item.city,
    });
  }

  const department = await DepartmentModel.create({
    tenantId: tenant._id,
    code: 'SALES',
    name: 'Sales',
  });
  const designation = await DesignationModel.create({
    tenantId: tenant._id,
    code: 'GEN',
    name: 'General',
  });
  await LeaveTypeModel.create({
    tenantId: tenant._id,
    name: 'Casual Leave',
    daysAllowed: 12,
  });
  await LeaveTypeModel.create({
    tenantId: tenant._id,
    name: 'Sick Leave',
    daysAllowed: 8,
  });

  for (const bank of [
    { name: 'HDFC Bank', code: 'HDFC' },
    { name: 'ICICI Bank', code: 'ICICI' },
    { name: 'SBI', code: 'SBI' },
    { name: 'Axis Bank', code: 'AXIS' },
    { name: 'Kotak Mahindra Bank', code: 'KOTAK' },
  ]) {
    await BankModel.create({
      tenantId: tenant._id,
      name: bank.name,
      code: bank.code,
      logoUrl: '',
      status: 'ACTIVE',
    });
  }

  const roleByOrg = new Map<OrgRole, Id>();
  for (const orgRole of ORG_ROLES) {
    const role = await HrmRoleModel.create({
      tenantId: tenant._id,
      name: ORG_ROLE_LABELS[orgRole],
      key: orgRole.toLowerCase().replace(/_/g, '-'),
      description: ROLE_DESCRIPTIONS[orgRole],
      minAge: 18,
      orgRole,
      permissions: [...DEFAULT_ORG_ROLE_PERMISSIONS[orgRole]],
    });
    roleByOrg.set(orgRole, role._id as Id);
    console.log(`  role ${orgRole} · ${ORG_ROLE_SCOPE[orgRole]}`);
  }

  const homeBranch = branchDocs[0];
  let phoneSeq = 9000001000;

  // 1) Business Head (company-wide) — home branch for payroll/attendance attachment
  const businessHead = await createEmployee({
    tenantId: tenant._id,
    code: 'MZ-BH-01',
    firstName: 'Bala',
    lastName: 'Business',
    email: 'business.head@acme.test',
    phone: String(++phoneSeq),
    branchId: homeBranch.branchId,
    departmentId: department._id as Id,
    designationId: designation._id as Id,
    orgRole: 'BUSINESS_HEAD',
    roleId: roleByOrg.get('BUSINESS_HEAD')!,
  });
  await createLoginUser({
    tenantId: tenant._id,
    email: 'business.head@acme.test',
    firstName: 'Bala',
    lastName: 'Business',
    orgRole: 'BUSINESS_HEAD',
    employeeId: businessHead._id as Id,
    passwordHash,
  });

  // 2) Regional Head per state
  const regionalByState = new Map<string, Id>();
  for (const [stateCode, state] of Object.entries(stateDocs)) {
    const home = branchDocs.find((b) => b.stateCode === stateCode) ?? homeBranch;
    const email = `${stateCode.toLowerCase()}.regional@acme.test`;
    const emp = await createEmployee({
      tenantId: tenant._id,
      code: `MZ-${stateCode}-RH`,
      firstName: `${stateCode} Regional`,
      lastName: 'Head',
      email,
      phone: String(++phoneSeq),
      branchId: home.branchId,
      departmentId: department._id as Id,
      designationId: designation._id as Id,
      orgRole: 'REGIONAL_HEAD',
      roleId: roleByOrg.get('REGIONAL_HEAD')!,
      managerId: businessHead._id as Id,
      scopeStateId: state._id as Id,
    });
    regionalByState.set(stateCode, emp._id as Id);
    await createLoginUser({
      tenantId: tenant._id,
      email,
      firstName: `${stateCode} Regional`,
      lastName: 'Head',
      orgRole: 'REGIONAL_HEAD',
      employeeId: emp._id as Id,
      passwordHash,
    });
    console.log(`  login ${email} · REGIONAL_HEAD · ${stateCode}`);
  }

  // 3) Area Head per city
  const areaByCity = new Map<string, Id>();
  for (const [cityName, city] of cityDocs.entries()) {
    const home = branchDocs.find((b) => b.cityName === cityName) ?? homeBranch;
    const slug = cityName.toLowerCase().replace(/\s+/g, '');
    const email = `${slug}.area@acme.test`;
    const emp = await createEmployee({
      tenantId: tenant._id,
      code: `MZ-${slug.slice(0, 6).toUpperCase()}-AH`,
      firstName: cityName,
      lastName: 'Area',
      email,
      phone: String(++phoneSeq),
      branchId: home.branchId,
      departmentId: department._id as Id,
      designationId: designation._id as Id,
      orgRole: 'AREA_HEAD',
      roleId: roleByOrg.get('AREA_HEAD')!,
      managerId: regionalByState.get(city.stateCode),
      scopeCityId: city._id,
    });
    areaByCity.set(cityName, emp._id as Id);
    await createLoginUser({
      tenantId: tenant._id,
      email,
      firstName: cityName,
      lastName: 'Area',
      orgRole: 'AREA_HEAD',
      employeeId: emp._id as Id,
      passwordHash,
    });
    console.log(`  login ${email} · AREA_HEAD · ${cityName}`);
  }

  // 4) Per branch: Branch Manager + Sales Manager + 2 Acquisition Managers
  let loginCount = 1 + regionalByState.size + areaByCity.size; // business head already counted
  for (const [index, b] of branchDocs.entries()) {
    const code = b.code.toLowerCase();
    const areaHeadId = areaByCity.get(b.cityName);
    const firstNames = ['Kavya', 'Arun', 'Meena', 'Vikram', 'Priya', 'Nikhil'];

    const branchManager = await createEmployee({
      tenantId: tenant._id,
      code: `MZ-${b.code}-BM`,
      firstName: firstNames[index] ?? `BM${index + 1}`,
      lastName: b.name.replace(/\s+/g, ''),
      email: `${code}.bm@acme.test`,
      phone: String(++phoneSeq),
      branchId: b.branchId,
      departmentId: department._id as Id,
      designationId: designation._id as Id,
      orgRole: 'BRANCH_MANAGER',
      roleId: roleByOrg.get('BRANCH_MANAGER')!,
      managerId: areaHeadId,
    });
    await createLoginUser({
      tenantId: tenant._id,
      email: `${code}.bm@acme.test`,
      firstName: firstNames[index] ?? `BM${index + 1}`,
      lastName: b.name.replace(/\s+/g, ''),
      orgRole: 'BRANCH_MANAGER',
      employeeId: branchManager._id as Id,
      passwordHash,
    });

    const salesManager = await createEmployee({
      tenantId: tenant._id,
      code: `MZ-${b.code}-SM`,
      firstName: ['Ram', 'Sana', 'Dev', 'Anu', 'Hari', 'Omar'][index] ?? `SM${index + 1}`,
      lastName: 'Sales',
      email: `${code}.sm@acme.test`,
      phone: String(++phoneSeq),
      branchId: b.branchId,
      departmentId: department._id as Id,
      designationId: designation._id as Id,
      orgRole: 'SALES_MANAGER',
      roleId: roleByOrg.get('SALES_MANAGER')!,
      managerId: branchManager._id as Id,
    });
    await createLoginUser({
      tenantId: tenant._id,
      email: `${code}.sm@acme.test`,
      firstName: ['Ram', 'Sana', 'Dev', 'Anu', 'Hari', 'Omar'][index] ?? `SM${index + 1}`,
      lastName: 'Sales',
      orgRole: 'SALES_MANAGER',
      employeeId: salesManager._id as Id,
      passwordHash,
    });

    for (const amIndex of [1, 2]) {
      const amEmail = `${code}.am${amIndex}@acme.test`;
      const am = await createEmployee({
        tenantId: tenant._id,
        code: `MZ-${b.code}-AM${amIndex}`,
        firstName: amIndex === 1 ? 'Meera' : 'Karthik',
        lastName: `${b.code}AM${amIndex}`,
        email: amEmail,
        phone: String(++phoneSeq),
        branchId: b.branchId,
        departmentId: department._id as Id,
        designationId: designation._id as Id,
        orgRole: 'ACQUISITION_MANAGER',
        roleId: roleByOrg.get('ACQUISITION_MANAGER')!,
        managerId: branchManager._id as Id,
        supervisorId: salesManager._id as Id,
      });
      await createLoginUser({
        tenantId: tenant._id,
        email: amEmail,
        firstName: amIndex === 1 ? 'Meera' : 'Karthik',
        lastName: `${b.code}AM${amIndex}`,
        orgRole: 'ACQUISITION_MANAGER',
        employeeId: am._id as Id,
        passwordHash,
      });

      // Demo lead owned by each acquisition manager
      await LeadModel.create({
        tenantId: tenant._id,
        name: `Lead ${b.code} ${amIndex}`,
        phone: `98${String(phoneSeq).slice(-8)}`,
        email: `lead.${code}.${amIndex}@demo.test`,
        source: 'MANUAL',
        loanType: amIndex === 1 ? 'PL' : 'BL',
        loanAmount: 250000 * amIndex,
        status: 'NOT_CALLED',
        notes: `Demo lead for ${b.name}`,
        assignedEmployeeId: am._id,
        countryId: india._id,
        stateId: b.stateId,
        cityId: b.cityId,
        branchId: b.branchId,
      });
    }

    loginCount += 4;
    console.log(
      `  branch ${b.code} (${b.name}): BM + SM + AM1 + AM2 → ${code}.bm|sm|am1|am2@acme.test`,
    );

    // Friendly aliases for Vadapalani (primary demo branch)
    if (b.code === 'VDP') {
      await UserModel.findOneAndUpdate(
        { tenantId: tenant._id, email: 'branch.manager@acme.test' },
        {
          $set: {
            firstName: firstNames[0],
            lastName: 'Vadapalani',
            roleKeys: [ROLE_KEYS.TENANT_MEMBER],
            permissions: [...DEFAULT_ORG_ROLE_PERMISSIONS.BRANCH_MANAGER],
            accessScope: 'BRANCH',
            employeeId: branchManager._id,
            status: 'ACTIVE',
            locale: 'en',
            passwordHash,
          },
        },
        { upsert: true },
      );
      await UserModel.findOneAndUpdate(
        { tenantId: tenant._id, email: 'sales.manager@acme.test' },
        {
          $set: {
            firstName: 'Ram',
            lastName: 'Sales',
            roleKeys: [ROLE_KEYS.TENANT_MEMBER],
            permissions: [...DEFAULT_ORG_ROLE_PERMISSIONS.SALES_MANAGER],
            accessScope: 'TEAM',
            employeeId: salesManager._id,
            status: 'ACTIVE',
            locale: 'en',
            passwordHash,
          },
        },
        { upsert: true },
      );
      await UserModel.findOneAndUpdate(
        { tenantId: tenant._id, email: 'acquisition.manager@acme.test' },
        {
          $set: {
            firstName: 'Meera',
            lastName: 'Acquire',
            roleKeys: [ROLE_KEYS.TENANT_MEMBER],
            permissions: [...DEFAULT_ORG_ROLE_PERMISSIONS.ACQUISITION_MANAGER],
            accessScope: 'SELF',
            employeeId: (
              await EmployeeModel.findOne({ tenantId: tenant._id, employeeCode: 'MZ-VDP-AM1' }).exec()
            )?._id,
            status: 'ACTIVE',
            locale: 'en',
            passwordHash,
          },
        },
        { upsert: true },
      );
      await UserModel.findOneAndUpdate(
        { tenantId: tenant._id, email: 'area.head@acme.test' },
        {
          $set: {
            firstName: 'Chennai',
            lastName: 'Area',
            roleKeys: [ROLE_KEYS.TENANT_MEMBER],
            permissions: [...DEFAULT_ORG_ROLE_PERMISSIONS.AREA_HEAD],
            accessScope: 'CITY',
            employeeId: areaByCity.get('Chennai'),
            status: 'ACTIVE',
            locale: 'en',
            passwordHash,
          },
        },
        { upsert: true },
      );
      await UserModel.findOneAndUpdate(
        { tenantId: tenant._id, email: 'regional.head@acme.test' },
        {
          $set: {
            firstName: 'TN Regional',
            lastName: 'Head',
            roleKeys: [ROLE_KEYS.TENANT_MEMBER],
            permissions: [...DEFAULT_ORG_ROLE_PERMISSIONS.REGIONAL_HEAD],
            accessScope: 'STATE',
            employeeId: regionalByState.get('TN'),
            status: 'ACTIVE',
            locale: 'en',
            passwordHash,
          },
        },
        { upsert: true },
      );
    }
  }

  await ensureAcquisitionRoleVariants(tenant._id);
  console.log('  roles ACQUISITION_MANAGER · Internal + Contract (separate permissions)');

  console.log('');
  console.log('Fresh multi-branch demo seed complete.');
  console.log(`Branches: ${branchDocs.length} · App logins ~${loginCount}+ aliases`);
  console.log('Password for ALL: Password123! · slug: acme-hr');
  console.log('');
  console.log('ADMIN: owner@acme.test  (client: admin)');
  console.log('APP hierarchy samples (client: app):');
  console.log('  business.head@acme.test');
  console.log('  tn.regional@acme.test | ap.regional@acme.test | ka.regional@acme.test');
  console.log('  chennai.area@acme.test | dindigul.area@acme.test | ...');
  console.log('  {branch}.bm@acme.test | {branch}.sm@acme.test | {branch}.am1@acme.test');
  console.log('  branch codes: vdp, ash, dgl, cbe, vja, blr');
  console.log('  aliases: branch.manager@ | sales.manager@ | acquisition.manager@ | area.head@ | regional.head@');

  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
