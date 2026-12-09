import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';

export enum UserRole {
  PATIENT = 'patient',
  ADMIN = 'admin',
  PARTNER = 'partner',
}

export enum UserStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
  SUSPENDED = 'suspended',
  DEACTIVATED = 'deactivated',
}

// Bump whenever ToS/Privacy/health-data-processing copy changes materially (PRD FR-1.5, TRD §6).
export const CURRENT_CONSENT_VERSION = '2026-01-01';

@Schema({ _id: false })
export class UserConsent {
  @Prop({ required: true })
  termsAccepted: boolean;

  @Prop({ required: true })
  privacyAccepted: boolean;

  @Prop({ required: true })
  healthDataProcessingAccepted: boolean;

  @Prop({ required: true })
  version: string;

  @Prop({ required: true })
  acceptedAt: Date;
}
export const UserConsentSchema = SchemaFactory.createForClass(UserConsent);

/**
 * U11: channels and categories are separate switches, so a patient who mutes
 * marketing (or email) still gets appointment reminders on the channels they
 * kept. SMS carries reminders only.
 */
@Schema({ _id: false })
export class NotificationPrefs {
  @Prop({ default: true }) push: boolean;
  @Prop({ default: true }) email: boolean;
  @Prop({ default: false }) sms: boolean;
  // Secure "your report is ready" links. The message itself carries no details.
  @Prop({ default: true }) whatsapp: boolean;

  @Prop({ default: true }) appointments: boolean;
  @Prop({ default: true }) results: boolean;
  @Prop({ default: true }) sharing: boolean;
  @Prop({ default: true }) medications: boolean;
  @Prop({ default: true }) family: boolean;
  @Prop({ default: false }) marketing: boolean;

  @Prop({ default: true }) hideSensitiveOnLockScreen: boolean;

  /**
   * The app schedules dose reminders on the phone itself (they fire offline
   * and cover family members); the server then skips its own dose pushes.
   */
  @Prop({ default: false }) medicationRemindersOnDevice: boolean;
}
export const NotificationPrefsSchema =
  SchemaFactory.createForClass(NotificationPrefs);

/** Admin sign-in second factor: an authenticator-app (TOTP) secret. Mandatory for admins. */
@Schema({ _id: false })
export class UserMfa {
  @Prop({ default: false }) enabled: boolean;

  // AES-256-GCM encrypted base32 secret (TotpService), never stored in clear.
  @Prop() secretEnc?: string;

  @Prop() enrolledAt?: Date;

  // Last accepted 30s step — a code is never accepted twice.
  @Prop() lastUsedStep?: number;

  @Prop({ default: 0 }) failedAttempts: number;

  @Prop() lockedUntil?: Date;
}
export const UserMfaSchema = SchemaFactory.createForClass(UserMfa);

export type UserDocument = HydratedDocument<User>;

@Schema({ timestamps: true })
export class User {
  @Prop({ required: true, trim: true })
  fullName: string;

  @Prop({
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
    index: true,
  })
  email: string;

  // Only one of passwordHash / oauthId is set, depending on sign-up method (PRD FR-1.2, FR-1.3).
  @Prop()
  passwordHash?: string;

  @Prop()
  oauthId?: string;

  @Prop()
  oauthProvider?: string;

  @Prop({ type: String, enum: UserRole, default: UserRole.PATIENT })
  role: UserRole;

  @Prop({ type: String, enum: UserStatus, default: UserStatus.ACTIVE })
  status: UserStatus;

  @Prop()
  suspendedAt?: Date;

  @Prop()
  deactivatedAt?: Date;

  @Prop()
  lastLoginAt?: Date;

  // Short numeric code emailed for the mobile app's reset-password screen
  // (entered alongside email + new password — no link/deep-link involved).
  @Prop()
  resetPasswordCode?: string;

  @Prop()
  resetPasswordCodeExpiresAt?: Date;

  @Prop({ default: 0 })
  resetPasswordAttempts?: number;

  // Wrong passwords in a row, and when sign-in reopens after too many.
  @Prop({ default: 0 })
  loginFailures?: number;

  @Prop()
  loginLockedUntil?: Date;

  // Captured once at registration; required before an account can be created (PRD FR-1.5).
  @Prop({ type: UserConsentSchema, required: true })
  consent: UserConsent;

  // U01: captured at sign-up; drive slot times, currency and copy.
  @Prop({ uppercase: true, trim: true })
  country?: string; // ISO 3166-1 alpha-2, e.g. "IN"

  @Prop({ trim: true })
  timezone?: string; // IANA, e.g. "Asia/Kolkata"

  @Prop({ trim: true })
  language?: string; // BCP 47, e.g. "en", "hi"

  // E.164. Unique among accounts that have one.
  @Prop({ trim: true, index: { unique: true, sparse: true } })
  phone?: string;

  /**
   * Family profiles: the guardian who manages this person (a child, an
   * elderly parent…). Such accounts have no sign-in of their own.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', index: true, sparse: true })
  managedBy?: Types.ObjectId;

  /**
   * Registered at a hospital's desk without the app: the organisation that
   * keeps this record. No sign-in; the phone stays on the hospital's intake
   * (not `phone`), so the person can still sign up in the app with it.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Provider', index: true, sparse: true })
  managedByProviderId?: Types.ObjectId;

  /** A desk record whose care was moved onto the person's app account. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' })
  mergedIntoId?: Types.ObjectId;

  /** How they're related to the guardian: child, parent, spouse… */
  @Prop()
  relation?: string;

  @Prop()
  phoneVerifiedAt?: Date;

  @Prop()
  emailVerifiedAt?: Date;

  // Hashed one-time code for phone / email verification and OTP sign-in (U01).
  @Prop()
  otpHash?: string;

  @Prop()
  otpExpiresAt?: Date;

  @Prop({ default: 0 })
  otpAttempts?: number;

  @Prop({ type: NotificationPrefsSchema, default: () => ({}) })
  notificationPrefs?: NotificationPrefs;

  // Admin accounts only.
  @Prop({ type: UserMfaSchema })
  mfa?: UserMfa;

  // Partner Portal: the sign-in allowed right now. Tokens from any other are refused.
  @Prop()
  partnerSessionId?: string;

  // Last keyboard/mouse/touch activity the portal reported for that session (10-minute sign-out).
  @Prop()
  partnerActiveAt?: Date;

  // Copied from the organisation while Ayuva has locked it: no partner tokens are accepted or issued.
  @Prop()
  facilityLockedAt?: Date;

  /** AYUVA Medical Wallet balance (INR) used for Care Pay & instant refunds. */
  @Prop({ default: 0, min: 0 })
  medicalWalletBalance?: number;

  // "Terminate web tokens": access and refresh tokens issued before this are refused.
  @Prop()
  tokensValidAfter?: Date;

  // Populated by the timestamps:true schema option — declared for typed access (Admin User Management, FR-12.1).
  createdAt?: Date;
}

export const UserSchema = SchemaFactory.createForClass(User);
