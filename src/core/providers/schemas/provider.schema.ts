import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';

export enum ProviderCategory {
  GP = 'GP',
  SPECIALIST = 'Specialist',
  HOSPITAL = 'Hospital',
  DIAGNOSTIC = 'Diagnostic',
  PHYSIO = 'Physio',
}

export enum ProviderStatus {
  PENDING = 'pending',
  UNDER_REVIEW = 'under_review',
  VERIFIED = 'verified',
  REJECTED = 'rejected',
  SUSPENDED = 'suspended',
  EXPIRED = 'expired',
  ACTIVE = 'active',
  INACTIVE = 'inactive',
}

@Schema({ _id: false })
export class ProviderLocation {
  @Prop({ required: true })
  label: string;

  @Prop({ required: true })
  address: string;

  @Prop()
  lat?: number;

  @Prop()
  lng?: number;
}
export const ProviderLocationSchema =
  SchemaFactory.createForClass(ProviderLocation);

export enum WorkingDay {
  MON = 'mon',
  TUE = 'tue',
  WED = 'wed',
  THU = 'thu',
  FRI = 'fri',
  SAT = 'sat',
  SUN = 'sun',
}

// Per-provider working days/hours/slot duration (PRD FR-14.1, FR-14.2). Optional —
// a provider with no schedule configured yet simply has no slots regenerated.
@Schema({ _id: false })
export class ProviderSchedule {
  @Prop({ type: [String], enum: WorkingDay, default: [] })
  workingDays: WorkingDay[];

  @Prop({ required: true })
  startTime: string;

  @Prop({ required: true })
  endTime: string;

  @Prop({ required: true })
  slotDurationMin: number;
}
export const ProviderScheduleSchema =
  SchemaFactory.createForClass(ProviderSchedule);

// Ad hoc holiday/blocked-date entries per provider, with a reason label (PRD FR-14.4).
@Schema({ _id: false })
export class ProviderBlockedDate {
  @Prop({ required: true })
  date: Date;

  @Prop({ required: true })
  reason: string;
}
export const ProviderBlockedDateSchema =
  SchemaFactory.createForClass(ProviderBlockedDate);

export enum CredentialDocType {
  MEDICAL_LICENSE = 'medical_license',
  REGISTRATION_CERTIFICATE = 'registration_certificate',
  ACCREDITATION = 'accreditation',
  OTHER = 'other',
}

/** A licence / registration document submitted for verification (A02). */
@Schema()
export class ProviderCredential {
  @Prop({ type: String, enum: CredentialDocType, required: true })
  docType: CredentialDocType;

  // Encrypted object key; the file is only streamed to admins and the owning organisation.
  @Prop({ required: true })
  fileRef: string;

  // System name (AYUVA-LIC-XXXX.pdf), never the uploader's own filename.
  @Prop({ required: true })
  fileName: string;

  @Prop({ required: true })
  mimeType: string;

  @Prop()
  sizeBytes?: number;

  @Prop({ required: true })
  uploadedAt: Date;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' })
  uploadedBy?: Types.ObjectId;

  @Prop({ type: String, enum: ['partner', 'admin'] })
  uploadedByRole?: 'partner' | 'admin';
}
export const ProviderCredentialSchema =
  SchemaFactory.createForClass(ProviderCredential);

/**
 * How the organisation's own documents (prescriptions, lab reports, summaries)
 * are headed and footed. Every field is optional; unset fields fall back to the
 * organisation's profile name, first location and phone.
 */
@Schema({ _id: false })
export class ProviderLetterhead {
  /** Name printed in the header, e.g. "Orange Labs & Diagnostics". */
  @Prop() displayName?: string;
  /** Small line under the name, e.g. "NABL accredited · Since 1998". */
  @Prop() tagline?: string;
  @Prop() addressLine?: string;
  /** Phone, email and website on one line. */
  @Prop() contactLine?: string;
  /** Registration / licence line, e.g. "Reg. no. KMC/12345 · GSTIN ...". */
  @Prop() registrationLine?: string;
  /** NABL accreditation (certificate) number, e.g. "MC-2345". */
  @Prop() nablNumber?: string;
  /** Printed above the page number on every page. */
  @Prop() footerNote?: string;
  /** Header accent colour as #rrggbb. */
  @Prop() accentColor?: string;
  /** Encrypted JPEG logo in storage. */
  @Prop() logoRef?: string;
}
export const ProviderLetterheadSchema =
  SchemaFactory.createForClass(ProviderLetterhead);

export type ProviderDocument = HydratedDocument<Provider>;

@Schema({ timestamps: true })
export class Provider {
  @Prop({ required: true, index: true })
  name: string;

  @Prop({ type: String, enum: ProviderCategory, required: true, index: true })
  type: ProviderCategory;

  @Prop({ type: [String], default: [], index: true })
  specialty: string[];

  @Prop({ type: [ProviderLocationSchema], default: [] })
  locations: ProviderLocation[];

  @Prop({ type: [String], default: [] })
  languages: string[];

  @Prop({ default: 0 })
  rating: number;

  @Prop({ default: 0 })
  avgWaitMinutes: number;

  @Prop()
  consultationFee?: number;

  // Video consultations (Partner Portal → Settings → Organisation); the app's
  // "Online consultation available" filter and the video fee come from these.
  @Prop({ default: false })
  videoConsultEnabled?: boolean;

  @Prop({ min: 0 })
  videoConsultFee?: number;

  // Insurers this provider is empanelled with, for out-of-pocket estimates in discovery.
  @Prop({ type: [Object], default: [] })
  insurancePanel: {
    insurer: string;
    cashless: boolean;
    opdCovered: boolean;
    copayPct?: number;
  }[];

  @Prop({
    type: String,
    enum: ProviderStatus,
    default: ProviderStatus.ACTIVE,
    index: true,
  })
  status: ProviderStatus;

  // Backs POST /providers/:id/save (PRD FR-6.5) — no separate join collection needed yet.
  @Prop({ type: [SchemaTypes.ObjectId], default: [] })
  savedByUserIds: Types.ObjectId[];

  @Prop({ type: ProviderScheduleSchema })
  schedule?: ProviderSchedule;

  @Prop({ type: [ProviderBlockedDateSchema], default: [] })
  blockedDates: ProviderBlockedDate[];

  @Prop()
  profileImageUrl?: string;

  @Prop({ type: ProviderLetterheadSchema })
  letterhead?: ProviderLetterhead;

  @Prop({ type: [SchemaTypes.ObjectId], ref: 'MedicalRecord' })
  verificationDocuments?: Types.ObjectId[];

  @Prop()
  licenseExpiryAt?: Date;

  @Prop({ default: 0 })
  totalAppointments?: number;

  @Prop({ default: 0 })
  completedAppointments?: number;

  @Prop({ default: 0 })
  cancellationRate?: number;

  @Prop({ default: 0 })
  noShowRate?: number;

  @Prop({ default: 0 })
  averageRating?: number;

  @Prop({ default: 0 })
  feedbackCount?: number;

  // Partner Portal (P01/P02): the partner login that owns/manages this provider profile.
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', index: true, sparse: true })
  ownerUserId?: Types.ObjectId;

  @Prop()
  email?: string;

  @Prop()
  phone?: string;

  @Prop()
  registrationNumber?: string;

  @Prop({ type: [String], default: [] })
  qualifications?: string[];

  @Prop()
  experienceYears?: number;

  @Prop()
  bio?: string;

  // When true, new bookings land as REQUESTED and the partner must accept/reject (P05).
  @Prop({ default: false })
  requiresApproval?: boolean;

  @Prop()
  verifiedAt?: Date;

  // Facility kill-switch: set while Ayuva has locked every staff login of this organisation.
  @Prop()
  lockedAt?: Date;

  @Prop()
  lockReason?: string;

  @Prop()
  verificationNotes?: string;

  // Licence / registration documents reviewed in the verification queue.
  @Prop({ type: [ProviderCredentialSchema], default: [] })
  credentials: (ProviderCredential & { _id?: Types.ObjectId })[];

  // Set when an admin pauses a live provider (compliance dispute, failed re-verification).
  @Prop()
  suspendedAt?: Date;

  @Prop({ trim: true })
  suspensionReason?: string;

  // Partner Portal: the organisation's departments (hospital OPD/IPD units,
  // lab sections) — used for staff, appointment and ward assignment and for
  // department analytics.
  @Prop({ type: [String], default: [] })
  departments?: string[];

  /** Super Admin configurable commission % (0-100); unset falls back to SystemSettings default. */
  @Prop({ min: 0, max: 100 })
  platformFeePercent?: number;

  /** Diagnostic centres only: shows the in-house consulting doctor split table on Billing when true. */
  @Prop({ default: false })
  inHouseDoctorsEnabled?: boolean;
}

export const ProviderSchema = SchemaFactory.createForClass(Provider);

// Supports free-text provider search (PRD FR-6.1, TRD §7 "provider search fields").
ProviderSchema.index({ name: 'text', specialty: 'text' });
