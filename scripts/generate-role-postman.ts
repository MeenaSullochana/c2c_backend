/**
 * Writes one Postman collection per employee role into backend/postman/.
 * Requests are picked from each role's default permissions in src/shared/constants/org-roles.ts.
 * Run: npm run postman:roles
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ORG_ROLES,
  ORG_ROLE_LABELS,
  ORG_ROLE_SCOPE,
  PERMISSIONS as P,
  defaultPermissionsFor,
  type EmploymentType,
  type OrgRole,
} from '../src/shared';

type Item = Record<string, unknown>;
type Opts = { perm?: string | string[]; desc?: string; body?: unknown; test?: string[]; noauth?: boolean };

const outDir = join(__dirname, '..', 'postman');
mkdirSync(outDir, { recursive: true });

const ACCOUNTS: Array<{ role: OrgRole; type: EmploymentType; file: string; id: string; code: string }> = [
  { role: 'BUSINESS_HEAD', type: 'INTERNAL', file: 'business-head', id: 'business.head@acme.test', code: 'MZ-BH-01' },
  { role: 'REGIONAL_HEAD', type: 'INTERNAL', file: 'regional-head', id: 'tn.regional@acme.test', code: 'MZ-TN-RH' },
  { role: 'AREA_HEAD', type: 'INTERNAL', file: 'area-head', id: 'chennai.area@acme.test', code: 'MZ-CHENNA-AH' },
  { role: 'BRANCH_MANAGER', type: 'INTERNAL', file: 'branch-manager', id: 'vdp.bm@acme.test', code: 'MZ-VDP-BM' },
  { role: 'SALES_MANAGER', type: 'INTERNAL', file: 'sales-manager', id: 'vdp.sm@acme.test', code: 'MZ-VDP-SM' },
  { role: 'ACQUISITION_MANAGER', type: 'INTERNAL', file: 'acquisition-manager', id: 'vdp.am1@acme.test', code: 'MZ-VDP-AM1' },
  { role: 'ACQUISITION_MANAGER', type: 'CONTRACT', file: 'acquisition-manager-contract', id: 'MC-0001', code: 'MC-0001' },
];

const SCOPE_TEXT: Record<string, string> = {
  ALL: 'the whole company',
  STATE: 'their own state',
  CITY: 'their own city',
  BRANCH: 'their own branch',
  TEAM: 'themselves and the people who report to them',
  SELF: 'only their own records',
};

const LEVEL_TEXT: Partial<Record<OrgRole, string>> = {
  BUSINESS_HEAD: 'Regional Heads',
  REGIONAL_HEAD: 'Area Heads in your state',
  AREA_HEAD: 'branches in your city',
  BRANCH_MANAGER: 'Sales Managers in your branch (and Acquisition Managers who report to you directly)',
  SALES_MANAGER: 'the Acquisition Managers who report to you',
};

const LEVEL_SHAPE =
  'Response: `parent` (what is open), `breadcrumb` (path back up), `summary` (totals for everyone below), ' +
  '`nodes` (next level only; each has kind "employee" or "branch", underCount and canDrill), ' +
  '`branches` (every branch below), `members` (everyone below at any depth). ' +
  'Lead and call figures need team.performance.view.';

const save = (key: string, expr: string) => [`{ const v = ${expr}; if (v) pm.collectionVariables.set('${key}', v); }`];
const first = (key: string) => save(key, 'Array.isArray(d) && d[0] && d[0].id');
const pick = (key: string, cond: string) =>
  save(key, `Array.isArray(d) && (d.find((x) => ${cond}) || {}).id`);

function request(name: string, method: string, fullPath: string, o: Opts = {}): Item {
  const [path, qs] = fullPath.split('?');
  const perms = o.perm ? ([] as string[]).concat(o.perm) : [];
  const url: Record<string, unknown> = {
    raw: `{{baseUrl}}${fullPath}`,
    host: ['{{baseUrl}}'],
    path: path.split('/').filter(Boolean),
  };
  if (qs) {
    url.query = qs.split('&').map((pair) => {
      const [key, value] = pair.split('=');
      return { key, value };
    });
  }
  const req: Record<string, unknown> = {
    method,
    header: o.body !== undefined ? [{ key: 'Content-Type', value: 'application/json' }] : [],
    url,
    description: [perms.length ? `Permission: ${perms.join(' or ')}.` : '', o.desc ?? ''].filter(Boolean).join(' '),
  };
  if (o.body !== undefined) {
    req.body = { mode: 'raw', raw: JSON.stringify(o.body, null, 2), options: { raw: { language: 'json' } } };
  }
  if (o.noauth) req.auth = { type: 'noauth' };
  const item: Item = { name, request: req };
  if (o.test) {
    item.event = [
      { listen: 'test', script: { type: 'text/javascript', exec: ['const d = pm.response.json();', ...o.test] } },
    ];
  }
  return item;
}

function build(account: (typeof ACCOUNTS)[number]) {
  const { role, type } = account;
  const granted = new Set<string>(defaultPermissionsFor(role, type));
  const has = (perm: string | string[]) => ([] as string[]).concat(perm).some((key) => granted.has(key));
  const scope = ORG_ROLE_SCOPE[role];
  const isAcq = role === 'ACQUISITION_MANAGER';
  const title = isAcq ? `${ORG_ROLE_LABELS[role]} - ${type === 'CONTRACT' ? 'Contract' : 'Internal'}` : ORG_ROLE_LABELS[role];
  const below = ORG_ROLES.slice(ORG_ROLES.indexOf(role) + 1);
  const manager = has(P.TEAM_VIEW) && has(P.APP_MODULE_TEAM);
  const teamPerm = `${P.APP_MODULE_TEAM} + ${P.TEAM_VIEW}`;

  /** Included only when the role holds the permission. */
  const r = (perm: string | string[], name: string, method: string, path: string, o: Opts = {}) =>
    has(perm) ? request(name, method, path, { ...o, perm }) : null;
  const refused = (perm: string, name: string, method: string, path: string, body?: unknown) =>
    has(perm)
      ? null
      : request(`${name} (not allowed)`, method, path, {
          desc: `Needs ${perm}, which ${title} does not have by default. Expect 403.`,
          body,
          test: ["pm.test('forbidden', () => pm.response.to.have.status(403));"],
        });

  const folders: Array<[string, Array<Item | null>, string?]> = [];

  folders.push([
    'Auth and app profile',
    [
      request('Login (employee app)', 'POST', '/auth/login', {
        noauth: true,
        desc: `Employee code (${account.code}) or email. Saves the token, your employee id and your location ids.`,
        body: { identifier: '{{identifier}}', password: '{{password}}', client: 'app', tenantSlug: '{{tenantSlug}}' },
        test: [
          "pm.test('login ok', () => pm.response.to.have.status(200));",
          `pm.test('role is ${role}', () => pm.expect(d.user.orgRole).to.eql('${role}'));`,
          ...save('accessToken', 'd.tokens && d.tokens.accessToken'),
          ...save('refreshToken', 'd.tokens && d.tokens.refreshToken'),
          ...save('myEmployeeId', 'd.user && d.user.employeeId'),
          ...['country', 'state', 'city', 'branch'].flatMap((k) => save(`${k}Id`, `d.user && d.user.${k} && d.user.${k}.id`)),
        ],
      }),
      request('Me', 'GET', '/auth/me', { desc: 'Profile, effective permissions and data scope.' }),
      r(P.APP_ACCESS, 'Bootstrap (menu, modules, permissions)', 'GET', '/app/bootstrap', {
        desc: 'Build the app menu from `modules`. Do not hard-code menu items in the app.',
        test: save('branchId', 'd.branch && d.branch.id'),
      }),
      request('Refresh token', 'POST', '/auth/refresh', {
        noauth: true,
        body: { refreshToken: '{{refreshToken}}' },
        test: [...save('accessToken', 'd.accessToken'), ...save('refreshToken', 'd.refreshToken')],
      }),
      request('Logout', 'POST', '/auth/logout', { body: { refreshToken: '{{refreshToken}}' } }),
    ],
  ]);

  if (manager) {
    const team = (name: string, path: string, desc: string, test?: string[]) =>
      request(name, 'GET', path, { perm: teamPerm, desc, test });
    const pickPeople = [
      ...save('teamMemberId', 'd.members && d.members[0] && d.members[0].id'),
      ...save('employeeId', "d.members && (d.members.find((m) => m.orgRole === 'ACQUISITION_MANAGER') || d.members[0] || {}).id"),
    ];
    const drill = below.some((b) => b !== 'ACQUISITION_MANAGER');
    folders.push([
      'My team (drill-down)',
      [
        team('Open my team', '/app/team/hierarchy', `First screen. \`nodes\` = ${LEVEL_TEXT[role]}. ${LEVEL_SHAPE}`, [
          ...pickPeople,
          ...save('underId', 'd.members && (d.members.find((m) => m.canDrill) || {}).id'),
          ...save('teamBranchId', '(d.branches && d.branches[0] && d.branches[0].id) || (d.members && d.members[0] && d.members[0].branchId)'),
        ]),
        drill
          ? team(
              'Open one person: everyone under them',
              '/app/team/under/{{underId}}',
              'Call when a node with kind "employee" and canDrill true is tapped. The test moves `underId` one level deeper, so sending this again keeps drilling down.',
              [
                ...save('teamMemberId', 'd.members && d.members[0] && d.members[0].id'),
                ...save('teamBranchId', 'd.branches && d.branches[0] && d.branches[0].id'),
                ...save('underId', 'd.members && (d.members.find((m) => m.canDrill) || {}).id'),
              ],
            )
          : null,
        team('All my branches', '/app/team/branches', 'Every branch you cover, with its manager, head count and totals.', [
          ...save('teamBranchId', 'd.branches && d.branches[0] && d.branches[0].id'),
        ]),
        team(
          'Open one branch: everyone in it',
          '/app/team/branch/{{teamBranchId}}',
          'Call when a node with kind "branch" is tapped. Same response as "Open my team".',
          save('teamMemberId', 'd.members && d.members[0] && d.members[0].id'),
        ),
        team(
          'One employee profile',
          '/app/team/{{teamMemberId}}',
          'Profile, reporting line, login status, 14-day attendance, leaves, leads and calls. `team` holds everyone under this person.',
        ),
        team('Flat list: everyone under me', '/app/team', 'All employees under you in one list.'),
        team('Flat list: search', '/app/team?search=a', 'Search by name, employee code or phone.'),
        team('Flat list: filter by role', `/app/team?orgRole=${below[0]}`, `Roles below you: ${below.join(', ')}.`),
        team('Flat list: filter by branch', '/app/team?branchId={{teamBranchId}}', ''),
        drill
          ? team(
              'Flat list: filter inside one person\'s team',
              '/app/team?underId={{underId}}&orgRole=ACQUISITION_MANAGER',
              'Combine underId with search, orgRole, branchId or status.',
            )
          : null,
        team('Flat list: include inactive', '/app/team?status=ALL', 'ACTIVE (default), INACTIVE or ALL.'),
      ],
      `Hierarchy: ${ORG_ROLES.slice(ORG_ROLES.indexOf(role)).map((x) => ORG_ROLE_LABELS[x]).join(' > ')}. Anyone outside your scope returns 403 hrm.employee_out_of_scope.`,
    ]);
  }

  folders.push([
    'Employees',
    [
      r(P.HRM_EMPLOYEE_VIEW, 'List employees', 'GET', '/hrm/employees', {
        test: pick('employeeId', "x.orgRole === 'ACQUISITION_MANAGER'"),
      }),
      r(P.HRM_EMPLOYEE_VIEW, 'List employees by branch', 'GET', '/hrm/employees?branchId={{branchId}}'),
      r(P.HRM_EMPLOYEE_VIEW, 'List employees by role', 'GET', '/hrm/employees?orgRole=ACQUISITION_MANAGER'),
      r(P.HRM_EMPLOYEE_VIEW, 'Work info list', 'GET', '/hrm/work-info'),
      r(P.HRM_EMPLOYEE_VIEW, 'Work info of one employee', 'GET', '/hrm/work-info/{{employeeId}}'),
      r(P.HRM_EMPLOYEE_VIEW, 'Departments', 'GET', '/hrm/departments'),
      r(P.HRM_EMPLOYEE_VIEW, 'Designations', 'GET', '/hrm/designations'),
    ],
  ]);

  const canAssign = has(P.LEAD_ASSIGN);
  const canStatus = has(P.LEAD_STATUS_UPDATE);
  const leadBody = {
    name: 'Test Customer',
    phone: '9000000001',
    email: '',
    loanType: 'PL',
    source: 'manual',
    countryId: '{{countryId}}',
    stateId: '{{stateId}}',
    cityId: '{{cityId}}',
    branchId: '{{leadBranchId}}',
    ...(canAssign ? { assignedEmployeeId: '{{assigneeId}}' } : {}),
    notes: 'Created from Postman',
  };
  const leadVars = [
    'const l = Array.isArray(d) ? (d.find((x) => x.assignedEmployee) || d[0]) : null;',
    ...save('leadId', 'l && l.id'),
    ...['country', 'state', 'city'].flatMap((k) => save(`${k}Id`, `l && l.${k} && l.${k}.id`)),
    ...save('leadBranchId', "(l && l.branch && l.branch.id) || pm.collectionVariables.get('branchId')"),
    ...save('assigneeId', 'l && l.assignedEmployee && l.assignedEmployee.id'),
  ];
  folders.push([
    'Leads',
    [
      r(P.LEAD_VIEW, `List leads (scope ${scope})`, 'GET', '/leads', {
        desc: 'Saves leadId and that lead\'s location ids for the requests below.',
        test: leadVars,
      }),
      r(P.LEAD_VIEW, 'List leads: filter by status', 'GET', '/leads?status=NOT_CALLED'),
      r(P.LEAD_VIEW, 'List leads: search', 'GET', '/leads?q=lead'),
      manager ? r(P.LEAD_VIEW, 'List leads of one employee', 'GET', '/leads?assignedEmployeeId={{employeeId}}') : null,
      manager ? r(P.LEAD_VIEW, 'List leads of one branch', 'GET', '/leads?branchId={{branchId}}') : null,
      r(P.LEAD_VIEW, 'Lead detail', 'GET', '/leads/{{leadId}}'),
      r(P.LEAD_CREATE, 'Create lead', 'POST', '/leads', {
        desc: canAssign
          ? 'The assignee must belong to the same branch as the lead. Assigning needs lead.assign.'
          : 'The lead is assigned to you automatically.',
        body: leadBody,
      }),
      r(P.LEAD_UPDATE, 'Update lead details', 'PATCH', '/leads/{{leadId}}', { body: { notes: 'Updated from Postman' } }),
      r(P.LEAD_ASSIGN, 'Reassign lead', 'PATCH', '/leads/{{leadId}}', {
        desc: 'Also needs lead.update. The assignee must belong to the lead\'s branch.',
        body: { assignedEmployeeId: '{{assigneeId}}' },
      }),
      r(P.LEAD_STATUS_UPDATE, 'Change lead status', 'PATCH', '/leads/{{leadId}}', {
        desc: 'Only for leads assigned to you. Values: NOT_CALLED, CALLED_NOT_CONTACTED, CONTACTED_NOT_INTERESTED, CONTACTED_FOLLOWUP, CONTACTED_NOT_ELIGIBLE, CONTACTED_INTERESTED, LOGIN, LOGIN_APPROVED, LOGIN_REJECTED, DISBURSED, RNR.',
        body: { status: 'CONTACTED_INTERESTED' },
      }),
      r(P.LEAD_FOLLOWUP_VIEW, 'Follow-ups of a lead', 'GET', '/leads/{{leadId}}/follow-ups'),
      r(P.LEAD_FOLLOWUP_CREATE, 'Add follow-up note', 'POST', '/leads/{{leadId}}/follow-ups', {
        desc: canStatus ? '' : 'Sending "status" here is refused (403 lead.status_forbidden).',
        body: { note: 'Spoke to the customer', nextFollowUpAt: '2027-01-05T10:00:00.000Z' },
      }),
      r(P.LEAD_STATUS_UPDATE, 'Add follow-up and change status', 'POST', '/leads/{{leadId}}/follow-ups', {
        desc: 'Also needs lead.followup.create. LOGIN_APPROVED and LOGIN_REJECTED require "remarks".',
        body: { note: 'Customer asked for a call back', status: 'CONTACTED_FOLLOWUP', nextFollowUpAt: '2027-01-06T10:00:00.000Z' },
      }),
      r(P.LEAD_FOLLOWUP_VIEW, 'Due reminders', 'GET', '/leads/reminders'),
      r(P.LEAD_FOLLOWUP_CREATE, 'Complete reminder', 'POST', '/leads/{{leadId}}/reminders/complete'),
      r(P.LEAD_IMPORT, 'Import leads (CSV text)', 'POST', '/leads/import', {
        body: { branchId: '{{branchId}}', files: [{ name: 'leads.csv', csvText: 'name,phone\nAsha,9000000002' }] },
      }),
    ],
  ]);

  folders.push([
    'Attendance and leave',
    [
      r(P.HRM_ATTENDANCE_VIEW, 'Attendance', 'GET', '/hrm/attendance'),
      manager ? r(P.HRM_ATTENDANCE_VIEW, 'Attendance of one employee', 'GET', '/hrm/attendance?employeeId={{employeeId}}') : null,
      r(P.HRM_ATTENDANCE_MARK, 'Clock in (myself)', 'POST', '/hrm/attendance/clock-in', { body: {} }),
      r(P.HRM_ATTENDANCE_MARK, 'Clock out (myself)', 'POST', '/hrm/attendance/clock-out', { body: {} }),
      r(P.HRM_LEAVE_VIEW, 'Leave types', 'GET', '/hrm/leave-types', { test: first('leaveTypeId') }),
      r(P.HRM_LEAVE_MANAGE, 'Create leave type', 'POST', '/hrm/leave-types', { body: { name: 'Optional leave', daysAllowed: 2 } }),
      r(P.HRM_LEAVE_VIEW, 'Leave requests', 'GET', '/hrm/leaves', {
        test: has(P.HRM_LEAVE_APPROVE)
          ? pick('leaveId', "x.status === 'PENDING' && x.employee && x.employee.id !== pm.collectionVariables.get('myEmployeeId')")
          : first('leaveId'),
      }),
      manager ? r(P.HRM_LEAVE_VIEW, 'Pending leave requests', 'GET', '/hrm/leaves?status=PENDING') : null,
      manager ? r(P.HRM_LEAVE_VIEW, 'Leave of one employee', 'GET', '/hrm/leaves?employeeId={{employeeId}}') : null,
      r(P.HRM_LEAVE_APPLY, 'Apply for my own leave', 'POST', '/hrm/leaves', {
        body: { leaveTypeId: '{{leaveTypeId}}', startDate: '2027-01-10', endDate: '2027-01-11', reason: 'Personal' },
      }),
      r(P.HRM_LEAVE_MANAGE, 'Apply leave for a team member', 'POST', '/hrm/leaves', {
        body: { employeeId: '{{employeeId}}', leaveTypeId: '{{leaveTypeId}}', startDate: '2027-01-12', endDate: '2027-01-12', reason: 'Personal' },
        test: save('leaveId', 'd.id'),
      }),
      r(P.HRM_LEAVE_APPROVE, 'Approve leave', 'POST', '/hrm/leaves/{{leaveId}}/approve', {
        desc: 'You cannot approve your own leave.',
        body: {},
      }),
      r(P.HRM_LEAVE_APPROVE, 'Reject leave', 'POST', '/hrm/leaves/{{leaveId}}/reject', { body: {} }),
    ],
  ]);

  folders.push([
    'Payslips and offer letters',
    [
      r(P.HRM_PAYSLIP_VIEW, 'Payslips', 'GET', '/hrm/payslips', { test: first('payslipId') }),
      r(P.HRM_PAYSLIP_VIEW, 'Payslips for one month', 'GET', '/hrm/payslips?period=2026-11'),
      r(P.HRM_PAYSLIP_VIEW, 'Payslip detail', 'GET', '/hrm/payslips/{{payslipId}}'),
      r(P.HRM_OFFER_LETTER_VIEW, 'List offer letters', 'GET', '/offer-letters', { test: first('offerId') }),
      r(P.HRM_OFFER_LETTER_VIEW, 'Offer letters: sent only', 'GET', '/offer-letters?status=SENT'),
      r(P.HRM_OFFER_LETTER_VIEW, 'Offer letter detail', 'GET', '/offer-letters/{{offerId}}'),
    ],
  ]);

  folders.push([
    'Dialer',
    [
      r([P.DIALER_USE, P.DIALER_QUEUE_VIEW], 'Call queue', 'GET', '/dialer/queue', {
        test: save('leadId', 'd.items && d.items[0] && d.items[0].id'),
      }),
      r(P.DIALER_USE, 'Log a call', 'POST', '/dialer/calls', {
        desc: 'outcome: CONNECTED, NO_ANSWER, BUSY, RNR, WRONG_NUMBER, FAILED.',
        body: { leadId: '{{leadId}}', durationSec: 95, outcome: 'CONNECTED', notes: 'Interested, call tomorrow' },
      }),
      r([P.DIALER_USE, P.DIALER_REPORT_VIEW], 'Calls log (7 days)', 'GET', '/dialer/calls'),
      r([P.DIALER_USE, P.DIALER_REPORT_VIEW], 'Calls log for one lead', 'GET', '/dialer/calls?leadId={{leadId}}'),
      r(P.DIALER_REPORT_VIEW, 'Calls log of one employee', 'GET', '/dialer/calls?employeeId={{employeeId}}'),
      r(P.DIALER_REPORT_VIEW, 'Team call report (7 days)', 'GET', '/dialer/report'),
      r(P.DIALER_REPORT_VIEW, 'Team call report: date range', 'GET', '/dialer/report?from=2026-12-01&to=2026-12-31'),
    ],
  ]);

  folders.push([
    'Loan forms',
    [
      r(P.LOAN_FORM_VIEW, 'List loan forms', 'GET', '/loan-forms', {
        test: [...first('loanFormId'), ...(has(P.LOAN_FORM_APPROVE) ? pick('loanFormId', "x.status === 'SUBMITTED'") : [])],
      }),
      r(P.LOAN_FORM_VIEW, 'List: submitted only', 'GET', '/loan-forms?status=SUBMITTED', {
        desc: 'DRAFT, SUBMITTED, APPROVED, REJECTED.',
      }),
      r(P.LOAN_FORM_CREATE, 'Create loan form (draft)', 'POST', '/loan-forms', {
        body: {
          applicantName: 'Test Customer',
          phone: '9000000001',
          city: 'Chennai',
          companyName: 'Example Pvt Ltd',
          monthlyIncome: 60000,
          loanType: 'PL',
          bankName: 'HDFC Bank',
          amount: 300000,
          tenureMonths: 36,
        },
        test: save('loanFormId', 'd.id'),
      }),
      r(P.LOAN_FORM_VIEW, 'Loan form detail', 'GET', '/loan-forms/{{loanFormId}}'),
      r(P.LOAN_FORM_UPDATE, 'Edit draft loan form', 'PATCH', '/loan-forms/{{loanFormId}}', {
        desc: 'Only your own DRAFT forms.',
        body: { amount: 350000, notes: 'Amount revised' },
      }),
      r(P.LOAN_FORM_SUBMIT, 'Submit loan form', 'POST', '/loan-forms/{{loanFormId}}/submit', {
        desc: 'Moves your DRAFT to SUBMITTED for approval.',
      }),
      r(P.LOAN_FORM_APPROVE, 'Approve loan form', 'POST', '/loan-forms/{{loanFormId}}/approve', {
        desc: 'Form must be SUBMITTED.',
        body: { remarks: 'Documents verified' },
      }),
      r(P.LOAN_FORM_APPROVE, 'Reject loan form', 'POST', '/loan-forms/{{loanFormId}}/reject', {
        desc: 'remarks is required.',
        body: { remarks: 'Income proof missing' },
      }),
    ],
  ]);

  const alert = (extra: object) => ({ title: 'Month-end target', message: 'Please close pending files by Friday.', severity: 'INFO', ...extra });
  const sent = save('sentAlertId', 'd.id');
  folders.push([
    'Alerts',
    [
      r(P.ALERT_VIEW, 'My inbox', 'GET', '/alerts', { test: save('alertId', 'd.items && d.items[0] && d.items[0].id') }),
      r(P.ALERT_VIEW, 'Mark alert as read', 'POST', '/alerts/{{alertId}}/read'),
      r(P.ALERT_BROADCAST, 'Send alert to everyone', 'POST', '/alerts', { body: alert({ audienceType: 'ALL' }), test: sent }),
      r(P.ALERT_CREATE, 'Send alert to selected roles', 'POST', '/alerts', {
        desc: 'Reaches only people inside your scope. severity: INFO, WARNING, CRITICAL.',
        body: alert({ audienceType: 'ROLE', orgRoles: ['ACQUISITION_MANAGER'] }),
        test: sent,
      }),
      r(P.ALERT_CREATE, 'Send alert to selected branches', 'POST', '/alerts', {
        body: alert({ audienceType: 'BRANCH', branchIds: ['{{branchId}}'] }),
        test: sent,
      }),
      r(P.ALERT_CREATE, 'Send alert to selected employees', 'POST', '/alerts', {
        body: alert({ audienceType: 'EMPLOYEE', employeeIds: ['{{employeeId}}'] }),
        test: sent,
      }),
      r(P.ALERT_CREATE, 'Alerts I sent', 'GET', '/alerts/sent', { test: first('sentAlertId') }),
      r(P.ALERT_CREATE, 'Delete an alert I sent', 'DELETE', '/alerts/{{sentAlertId}}'),
    ],
  ]);

  folders.push([
    'Company categories and reviews',
    [
      r(P.COMPANY_VIEW, 'Company categories', 'GET', '/company-categories?page=1&pageSize=50'),
      r(P.COMPANY_VIEW, 'Company categories: search', 'GET', '/company-categories?search=tech', {
        desc: 'Filters: search, bank, category, status.',
      }),
      r(P.COMPANY_VIEW, 'Company categories: meta', 'GET', '/company-categories/meta'),
      r(P.REVIEW_SUBMIT, 'Review config (Google review link)', 'GET', '/reviews/config'),
      r(P.REVIEW_SUBMIT, 'Submit a customer review', 'POST', '/reviews', {
        desc: 'Stays PENDING until a Superadmin approves it.',
        body: { reviewerName: 'Test Customer', rating: 5, comment: 'Quick and helpful service.', city: 'Chennai', loanType: 'PL' },
      }),
      r(P.REVIEW_SUBMIT, 'My review submissions', 'GET', '/reviews/mine'),
      r(P.REVIEW_VIEW, 'All reviews', 'GET', '/reviews'),
    ],
  ]);

  folders.push([
    'Dashboard and locations',
    [
      r(P.TENANT_VIEW, 'Dashboard summary', 'GET', '/dashboard/summary'),
      r(P.LEAD_VIEW, 'C2C dashboard', 'GET', '/dashboard/c2c'),
      r(P.LEAD_VIEW, 'C2C dashboard: date range', 'GET', '/dashboard/c2c?from=2026-12-01&to=2026-12-31'),
      r(P.LOCATION_VIEW, 'Location tree', 'GET', '/locations/tree'),
      r(P.LOCATION_VIEW, 'Countries', 'GET', '/locations/countries'),
      r(P.LOCATION_VIEW, 'States', 'GET', '/locations/states?countryId={{countryId}}'),
      r(P.LOCATION_VIEW, 'Cities', 'GET', '/locations/cities?stateId={{stateId}}'),
      r(P.BRANCH_VIEW, 'Branches', 'GET', '/branches'),
    ],
  ]);

  const anyId = '000000000000000000000000';
  folders.push([
    'Should be refused (403)',
    [
      refused(P.TEAM_VIEW, 'Open my team', 'GET', '/app/team/hierarchy'),
      refused(P.LEAD_STATUS_UPDATE, 'Change lead status', 'PATCH', '/leads/{{leadId}}', { status: 'DISBURSED' }),
      refused(P.LEAD_ASSIGN, 'Reassign lead', 'PATCH', '/leads/{{leadId}}', { assignedEmployeeId: null }),
      refused(P.LEAD_IMPORT, 'Import leads', 'POST', '/leads/import', {}),
      refused(P.HRM_EMPLOYEE_VIEW, 'List employees', 'GET', '/hrm/employees'),
      refused(P.HRM_LEAVE_APPROVE, 'Approve leave', 'POST', `/hrm/leaves/${anyId}/approve`, {}),
      refused(P.HRM_ATTENDANCE_MARK, 'Clock in', 'POST', '/hrm/attendance/clock-in', {}),
      refused(P.HRM_PAYSLIP_VIEW, 'Payslips', 'GET', '/hrm/payslips'),
      refused(P.HRM_OFFER_LETTER_VIEW, 'Offer letters', 'GET', '/offer-letters'),
      refused(P.DIALER_USE, 'Log a call', 'POST', '/dialer/calls', {}),
      refused(P.DIALER_REPORT_VIEW, 'Team call report', 'GET', '/dialer/report'),
      refused(P.LOAN_FORM_CREATE, 'Create loan form', 'POST', '/loan-forms', {}),
      refused(P.LOAN_FORM_APPROVE, 'Approve loan form', 'POST', `/loan-forms/${anyId}/approve`, {}),
      refused(P.ALERT_CREATE, 'Send alert', 'POST', '/alerts', {}),
      has(P.ALERT_CREATE)
        ? refused(P.ALERT_BROADCAST, 'Send alert to everyone', 'POST', '/alerts', alert({ audienceType: 'ALL' }))
        : null,
      refused(P.REVIEW_VIEW, 'All reviews', 'GET', '/reviews'),
      refused(P.ROLE_CREATE, 'Create a role', 'POST', '/hrm/roles', { name: 'Test', orgRole: 'SALES_MANAGER' }),
      refused(P.HRM_EMPLOYEE_CREATE, 'Create an employee', 'POST', '/hrm/employees', { firstName: 'X' }),
      refused(P.HRM_OFFER_LETTER_SEND, 'Send an offer letter', 'POST', `/offer-letters/${anyId}/send`),
      refused(P.ROLE_ASSIGN, 'Open the access manager', 'GET', '/access'),
    ],
    'These expect the default permissions. If a Superadmin granted the permission to this role, the call will succeed.',
  ]);

  const item = folders
    .map(([name, items, description]) => ({ name, description: description ?? '', item: items.filter(Boolean) }))
    .filter((f) => f.item.length > 0)
    .map((f, i) => ({ ...f, name: `${i + 1}. ${f.name}` }));

  const used = new Set<string>(['accessToken', 'refreshToken']);
  for (const match of JSON.stringify(item).matchAll(/\{\{(\w+)\}\}/g)) used.add(match[1]);
  const fixed: Record<string, string> = {
    baseUrl: 'http://localhost:3000/api',
    identifier: account.id,
    password: type === 'CONTRACT' ? '' : 'Password123!',
    tenantSlug: 'acme-hr',
  };
  const variable = [...new Set([...Object.keys(fixed), ...used])].map((key) => ({ key, value: fixed[key] ?? '' }));

  const description = [
    `# ${title} (employee app)`,
    `Data scope **${scope}**: ${SCOPE_TEXT[scope]}.`,
    'Run **1. Auth and app profile > Login** first. It stores the token. List requests store the ids used by later requests.',
    type === 'CONTRACT'
      ? 'Set the collection variables `identifier` (a Contract MC code or email) and `password` before logging in.'
      : '',
    'For the hosted backend set `baseUrl` to https://c2c-backend-1.onrender.com/api after it is redeployed.',
    `## Default permissions (${granted.size})`,
    'A Superadmin can change these on the Roles page. `/app/bootstrap` always returns the live set.',
    [...granted].sort().map((key) => `- \`${key}\``).join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    info: {
      name: `MoneyZone: ${title} (employee app)`,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      description,
    },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] },
    variable,
    item,
  };
}

for (const account of ACCOUNTS) {
  const collection = build(account);
  writeFileSync(join(outDir, `${account.file}.postman_collection.json`), `${JSON.stringify(collection, null, 2)}\n`);
  const count = collection.item.reduce((sum, f) => sum + f.item.length, 0);
  console.log(`${account.file}.postman_collection.json  ${count} requests`);
}
