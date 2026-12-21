import mongoose, { Schema, type InferSchemaType, type Model } from 'mongoose';

/** Alerts, loan forms, offer letters and dialer call logs. All rows are tenant-scoped. */
const tenantRef = { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true };

// ---------------------------------------------------------------- alerts
export const ALERT_SEVERITIES = ['INFO', 'WARNING', 'CRITICAL'] as const;
export const ALERT_AUDIENCES = ['ALL', 'BRANCH', 'ROLE', 'EMPLOYEE'] as const;

const alertSchema = new Schema(
  {
    tenantId: tenantRef,
    title: { type: String, required: true, trim: true, maxlength: 120 },
    message: { type: String, required: true, trim: true, maxlength: 2000 },
    severity: { type: String, enum: ALERT_SEVERITIES, default: 'INFO' },
    audienceType: { type: String, enum: ALERT_AUDIENCES, required: true },
    /** Human label of who it was sent to (e.g. "Branch Manager · 3 branches"). */
    audienceLabel: { type: String, default: '' },
    /** Resolved at send time (empty for ALL). Always inside the sender's own data scope. */
    recipientEmployeeIds: { type: [Schema.Types.ObjectId], default: [] },
    expiresAt: { type: Date },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    createdByName: { type: String, default: '' },
    readBy: { type: [Schema.Types.ObjectId], default: [] },
  },
  { timestamps: true, collection: 'alerts' },
);
alertSchema.index({ tenantId: 1, createdAt: -1 });
alertSchema.index({ tenantId: 1, recipientEmployeeIds: 1 });

// ------------------------------------------------------------ loan forms
export const LOAN_FORM_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED'] as const;

const loanFormSchema = new Schema(
  {
    tenantId: tenantRef,
    formNo: { type: String, required: true },
    leadId: { type: Schema.Types.ObjectId, ref: 'Lead' },
    ownerEmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    applicantName: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String, trim: true, default: '' },
    email: { type: String, trim: true, lowercase: true, default: '' },
    city: { type: String, trim: true, default: '' },
    companyName: { type: String, trim: true, default: '' },
    companyCategory: { type: String, trim: true, default: '' },
    monthlyIncome: { type: Number, min: 0, default: 0 },
    loanType: { type: String, trim: true, default: 'PL' },
    bankName: { type: String, trim: true, default: '' },
    amount: { type: Number, required: true, min: 1 },
    tenureMonths: { type: Number, required: true, min: 1, max: 480 },
    notes: { type: String, trim: true, maxlength: 1000, default: '' },
    status: { type: String, enum: LOAN_FORM_STATUSES, default: 'DRAFT' },
    submittedAt: { type: Date },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    decidedAt: { type: Date },
    decisionRemarks: { type: String, trim: true, maxlength: 500, default: '' },
  },
  { timestamps: true, collection: 'loan_forms' },
);
loanFormSchema.index({ tenantId: 1, formNo: 1 }, { unique: true });
loanFormSchema.index({ tenantId: 1, status: 1, createdAt: -1 });

// --------------------------------------------------------- offer letters
export const OFFER_STATUSES = ['DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'REVOKED'] as const;

const offerLetterSchema = new Schema(
  {
    tenantId: tenantRef,
    offerNo: { type: String, required: true },
    candidateName: { type: String, required: true, trim: true, maxlength: 120 },
    candidateEmail: { type: String, required: true, trim: true, lowercase: true },
    candidatePhone: { type: String, trim: true, default: '' },
    orgRole: { type: String, required: true },
    employmentType: { type: String, enum: ['INTERNAL', 'CONTRACT'], default: 'INTERNAL' },
    designationTitle: { type: String, trim: true, default: '' },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    cityId: { type: Schema.Types.ObjectId, ref: 'City', required: true },
    stateId: { type: Schema.Types.ObjectId, ref: 'State', required: true },
    joiningDate: { type: Date, required: true },
    basicSalary: { type: Number, min: 0, default: 0 },
    hra: { type: Number, min: 0, default: 0 },
    allowances: { type: Number, min: 0, default: 0 },
    deductions: { type: Number, min: 0, default: 0 },
    validUntil: { type: Date },
    body: { type: String, required: true, maxlength: 8000 },
    status: { type: String, enum: OFFER_STATUSES, default: 'DRAFT' },
    sentAt: { type: Date },
    respondedAt: { type: Date },
    revokedAt: { type: Date },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, collection: 'offer_letters' },
);
offerLetterSchema.index({ tenantId: 1, offerNo: 1 }, { unique: true });
offerLetterSchema.index({ tenantId: 1, status: 1, createdAt: -1 });

// ------------------------------------------------------------- call logs
export const CALL_OUTCOMES = ['CONNECTED', 'NO_ANSWER', 'BUSY', 'RNR', 'WRONG_NUMBER', 'FAILED'] as const;

const callLogSchema = new Schema(
  {
    tenantId: tenantRef,
    leadId: { type: Schema.Types.ObjectId, ref: 'Lead', required: true, index: true },
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    startedAt: { type: Date, required: true },
    durationSec: { type: Number, min: 0, max: 36000, default: 0 },
    outcome: { type: String, enum: CALL_OUTCOMES, required: true },
    notes: { type: String, trim: true, maxlength: 500, default: '' },
  },
  { timestamps: true, collection: 'call_logs' },
);
callLogSchema.index({ tenantId: 1, startedAt: -1 });
callLogSchema.index({ tenantId: 1, employeeId: 1, startedAt: -1 });

export type AlertDoc = InferSchemaType<typeof alertSchema> & { _id: mongoose.Types.ObjectId };
export type LoanFormDoc = InferSchemaType<typeof loanFormSchema> & { _id: mongoose.Types.ObjectId };
export type OfferLetterDoc = InferSchemaType<typeof offerLetterSchema> & { _id: mongoose.Types.ObjectId };
export type CallLogDoc = InferSchemaType<typeof callLogSchema> & { _id: mongoose.Types.ObjectId };

export const AlertModel: Model<AlertDoc> =
  mongoose.models.Alert ?? mongoose.model<AlertDoc>('Alert', alertSchema);
export const LoanFormModel: Model<LoanFormDoc> =
  mongoose.models.LoanForm ?? mongoose.model<LoanFormDoc>('LoanForm', loanFormSchema);
export const OfferLetterModel: Model<OfferLetterDoc> =
  mongoose.models.OfferLetter ?? mongoose.model<OfferLetterDoc>('OfferLetter', offerLetterSchema);
export const CallLogModel: Model<CallLogDoc> =
  mongoose.models.CallLog ?? mongoose.model<CallLogDoc>('CallLog', callLogSchema);
