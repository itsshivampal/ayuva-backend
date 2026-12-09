import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AuditAction } from '../../audit-log/schemas/audit-log.schema';
import { patientAge } from '../../common/utils/age.util';
import {
  EmergencyContact,
  EmergencyContactDocument,
} from '../../core/health-profile/schemas/emergency-contact.schema';
import {
  HealthProfile,
  HealthProfileDocument,
} from '../../core/health-profile/schemas/health-profile.schema';
import {
  Medication,
  MedicationDocument,
} from '../../core/medications/schemas/medication.schema';
import { openCard } from '../../core/profile/emergency-card';
import { intakeSecret } from '../../core/profile/intake-secret';
import {
  AccessLog,
  AccessLogDocument,
} from '../../core/sharing/schemas/access-log.schema';
import {
  User,
  UserDocument,
  UserRole,
  UserStatus,
} from '../../core/users/schemas/user.schema';
import { InsuranceService } from '../../core/insurance/insurance.service';
import { SMS_SENDER } from '../../notifications/sms/sms-sender';
import type { SmsSender } from '../../notifications/sms/sms-sender';
import {
  PartnerPatientIntake,
  PartnerPatientIntakeDocument,
} from '../clinical/schemas/patient-intake.schema';
import type { PartnerActor } from '../rbac/partner-perm.guard';
import { Perm } from '../rbac/partner-permissions';

/** Opens a patient's Emergency Card for the emergency department. */
@Injectable()
export class PartnerErCardService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(HealthProfile.name)
    private readonly profileModel: Model<HealthProfileDocument>,
    @InjectModel(EmergencyContact.name)
    private readonly contactModel: Model<EmergencyContactDocument>,
    @InjectModel(Medication.name)
    private readonly medicationModel: Model<MedicationDocument>,
    @InjectModel(AccessLog.name)
    private readonly accessLogModel: Model<AccessLogDocument>,
    @InjectModel(PartnerPatientIntake.name)
    private readonly intakeModel: Model<PartnerPatientIntakeDocument>,
    @Inject(SMS_SENDER) private readonly sms: SmsSender,
    private readonly insurance: InsuranceService,
    private readonly audit: AuditLogService,
  ) {}

  /** Who the card belongs to. Their medical details only go to staff who triage. */
  async scan(actor: PartnerActor, code: string) {
    const user = await this.holder(code);
    await this.accessLogModel.create({
      userId: user._id,
      grantId: 'emergency-card',
      organisationName: actor.provider.name,
      recordTitle: 'your Emergency Card, in the emergency department',
      action: 'viewed',
      viewerUserId: actor.member.userId,
      viewerName: actor.member.fullName,
    });
    await this.audit.record({
      actorId: actor.userId,
      action: AuditAction.PARTNER_PATIENT_INTAKE,
      targetType: 'User',
      targetId: user.id as string,
      metadata: { providerId: actor.provider.id, via: 'emergency_card' },
      ipAddress: actor.ip,
    });
    const profile = await this.profileModel
      .findOne({ userId: user._id })
      .lean()
      .exec();
    return {
      name: user.fullName,
      age: profile ? (patientAge(profile).age ?? null) : null,
      gender: profile?.gender ?? null,
      contact: await this.contact(user._id),
      medical: await this.medical(actor, user._id),
    };
  }

  /** Registers the card's holder here, so their stay and reports reach their account. */
  async link(actor: PartnerActor, code: string): Promise<UserDocument> {
    const user = await this.holder(code);
    await this.intakeModel
      .updateOne(
        { providerId: actor.provider._id, patientId: user._id },
        {
          $setOnInsert: { source: 'qr' },
          $set: {
            scannedByMemberId: actor.member._id,
            scannedByName: actor.member.fullName,
            scannedAt: new Date(),
          },
        },
        { upsert: true },
      )
      .exec();
    return user;
  }

  async medical(actor: PartnerActor, patientId: Types.ObjectId) {
    if (!actor.permissions.includes(Perm.ER_TRIAGE)) return null;
    const [profile, medicines, user, insurance] = await Promise.all([
      this.profileModel.findOne({ userId: patientId }).lean().exec(),
      this.medicationModel
        .find({ userId: patientId, active: true })
        .select('name dosage')
        .lean()
        .exec(),
      this.userModel
        .findById(patientId)
        .select('medicalWalletBalance')
        .lean()
        .exec(),
      this.insurance.get(patientId),
    ]);
    return {
      bloodGroup: profile?.bloodGroup || null,
      allergies: profile?.allergies ?? [],
      conditions: profile?.conditions ?? [],
      medicines: medicines.map((m) => `${m.name} ${m.dosage}`.trim()),
      contact: await this.contact(patientId),
      walletBalance: user?.medicalWalletBalance ?? 0,
      insurance: insurance ?? null,
    };
  }

  /**
   * Texts the patient's emergency contact. The message names the hospital but
   * never the patient or why they're there.
   */
  async alertContact(
    actor: PartnerActor,
    patientId: Types.ObjectId,
  ): Promise<'sent' | 'not_sent'> {
    const contact = await this.contact(patientId);
    if (!contact || !this.sms.live) return 'not_sent';
    const phone = actor.provider.phone;
    const sent = await this.sms.send(
      contact.phone,
      `Someone who lists you as their emergency contact on AYUVA has arrived at ${actor.provider.name}.${phone ? ` Please call ${phone}.` : ''}`,
    );
    return sent ? 'sent' : 'not_sent';
  }

  private async contact(patientId: Types.ObjectId) {
    const c = await this.contactModel
      .findOne({ userId: patientId })
      .lean()
      .exec();
    return c?.phone ? { name: c.name ?? '', phone: c.phone } : null;
  }

  private async holder(code: string): Promise<UserDocument> {
    const card = openCard(code, intakeSecret());
    const user =
      card && Types.ObjectId.isValid(card.uid)
        ? await this.userModel
            .findOne({
              _id: card.uid,
              role: UserRole.PATIENT,
              status: UserStatus.ACTIVE,
            })
            .exec()
        : null;
    if (!card || !user)
      throw new BadRequestException('That isn’t an AYUVA Emergency Card');
    const profile = await this.profileModel
      .findOne({ userId: user._id })
      .select('emergencyCard')
      .lean()
      .exec();
    if ((profile?.emergencyCard ?? 1) !== card.v)
      throw new BadRequestException(
        'The patient has replaced this card with a newer one',
      );
    return user;
  }
}
