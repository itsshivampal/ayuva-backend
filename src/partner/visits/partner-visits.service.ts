import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuditAction } from '../../audit-log/schemas/audit-log.schema';
import { LiveBus } from '../../common/live/live-bus.service';
import { isSlotInPast } from '../../common/utils/slot-time.util';
import {
  Appointment,
  AppointmentDocument,
  AppointmentStatus,
} from '../../core/appointments/schemas/appointment.schema';
import {
  AppointmentSlot,
  AppointmentSlotDocument,
  AppointmentSlotStatus,
} from '../../core/providers/schemas/appointment-slot.schema';
import { AppNotificationsService } from '../../notifications/app-notifications.service';
import { PartnerDeskService } from '../clinical/partner-desk.service';
import { PartnerPatientsService } from '../clinical/partner-patients.service';
import { PartnerSafetyService } from '../clinical/partner-safety.service';
import {
  ConsultationNote,
  ConsultationNoteDocument,
} from '../clinical/schemas/consultation-note.schema';
import { PartnerDocumentsService } from '../documents/partner-documents.service';
import { slotNow } from '../hospital/clock';
import { PartnerBillPaymentsService } from '../hospital/partner-bill-payments.service';
import {
  PartnerVital,
  VitalDocument,
} from '../hospital/schemas/telemetry.schema';
import { PartnerAppointmentsService } from '../partner-appointments.service';
import type { PartnerActor } from '../rbac/partner-perm.guard';
import { OrgType, StaffRole } from '../rbac/partner-permissions';
import {
  MemberStatus,
  PartnerMember,
  PartnerMemberDocument,
} from '../staff/schemas/partner-member.schema';
import { VisitVitals, VisitVitalsDocument } from './visit-vitals.schema';
import { visitView } from './visit-view';
import {
  CheckInDto,
  DeskBookDto,
  SaveVitalsDto,
  VisitPaymentDto,
} from './visits.dto';

const DAY_MS = 86_400_000;
/** A review with the same doctor this soon after a consultation is free. */
const FREE_REVIEW_DAYS = 7;
/** Bookings that hold a doctor's time. */
const ACTIVE = [AppointmentStatus.REQUESTED, AppointmentStatus.CONFIRMED];

/**
 * An outpatient visit, from the front desk to the doctor: book or walk in,
 * check in and pay, vitals at the nurse's station, then the doctor.
 */
@Injectable()
export class PartnerVisitsService {
  constructor(
    @InjectModel(Appointment.name)
    private readonly appointmentModel: Model<AppointmentDocument>,
    @InjectModel(AppointmentSlot.name)
    private readonly slotModel: Model<AppointmentSlotDocument>,
    @InjectModel(PartnerMember.name)
    private readonly memberModel: Model<PartnerMemberDocument>,
    @InjectModel(VisitVitals.name)
    private readonly vitalsModel: Model<VisitVitalsDocument>,
    @InjectModel(PartnerVital.name)
    private readonly wardVitalModel: Model<VitalDocument>,
    @InjectModel(ConsultationNote.name)
    private readonly noteModel: Model<ConsultationNoteDocument>,
    private readonly appointments: PartnerAppointmentsService,
    private readonly patients: PartnerPatientsService,
    private readonly desk: PartnerDeskService,
    private readonly safety: PartnerSafetyService,
    private readonly receipts: PartnerBillPaymentsService,
    private readonly documents: PartnerDocumentsService,
    private readonly notifications: AppNotificationsService,
    private readonly live: LiveBus,
  ) {}

  // ── Front desk ────────────────────────────────────────────────────────────

  /** Doctors with their fee and queue, and what this patient already has today. */
  async deskOptions(actor: PartnerActor, patientId?: string) {
    const doctors = await this.doctors(actor);
    const today = await this.onDay(actor, slotNow(new Date()).date);
    const confirmed = today.filter(
      ({ a }) => a.status === AppointmentStatus.CONFIRMED,
    );
    const patient = patientId
      ? await this.patients.assertLinked(actor, patientId)
      : null;
    return {
      fee: actor.provider.consultationFee ?? 0,
      doctors: doctors.map((m) => ({
        id: m.id as string,
        name: m.fullName,
        title: m.title ?? null,
        department: m.department ?? null,
        fee: this.feeOf(actor, m),
        onDuty: m.onDuty,
        waiting: confirmed.filter(
          ({ a }) => a.arrivedAt && a.assignedMemberId?.equals(m._id),
        ).length,
      })),
      bookedToday: patient
        ? confirmed
            .filter(({ a }) => a.patientId.equals(patient._id))
            .map(({ a, slot }) => ({
              id: a.id as string,
              time: slot.time,
              memberId: a.assignedMemberId?.toString() ?? null,
              doctor: a.assignedName ?? null,
              arrived: !!a.arrivedAt,
              paid: a.paymentStatus === 'paid',
            }))
        : [],
      freeReviews: patient ? await this.freeReviews(actor, patient._id) : [],
    };
  }

  /** Times on a day when the doctor (or, without one, the organisation) is free. */
  async deskTimes(actor: PartnerActor, date: string, memberId?: string) {
    const day = new Date(`${date}T00:00:00.000Z`);
    if (Number.isNaN(day.getTime()))
      throw new BadRequestException('Choose a date');
    const slots = await this.slotModel
      .find({
        providerId: actor.provider._id,
        date: day,
        status: {
          $in: [AppointmentSlotStatus.OPEN, AppointmentSlotStatus.BOOKED],
        },
      })
      .sort({ time: 1 })
      .exec();
    // Several doctors can each see a patient at the same time.
    const perDoctor = !!memberId && (await this.doctors(actor)).length > 1;
    const busy = new Set(
      perDoctor
        ? (await this.onDay(actor, day))
            .filter(
              ({ a }) =>
                ACTIVE.includes(a.status) &&
                a.assignedMemberId?.toString() === memberId,
            )
            .map(({ slot }) => slot.time)
        : [],
    );
    const free = slots.filter(
      (s) => perDoctor || s.status === AppointmentSlotStatus.OPEN,
    );
    return {
      times: [...new Set(free.map((s) => s.time))].filter(
        (t) => !busy.has(t) && !isSlotInPast(day, t),
      ),
    };
  }

  /** Books a patient in: now (a walk-in, straight to the queue) or at a later time. */
  async book(actor: PartnerActor, dto: DeskBookDto, freeReview = false) {
    const patient = await this.patients.assertLinked(actor, dto.patientId);
    const member = await this.doctor(actor, dto.memberId);
    const now = new Date();
    const walkIn = !dto.date || !dto.time;
    if (walkIn) {
      const here = (await this.onDay(actor, slotNow(now).date)).find(
        ({ a }) =>
          a.patientId.equals(patient._id) &&
          a.status === AppointmentStatus.CONFIRMED &&
          a.arrivedAt,
      );
      if (here)
        throw new ConflictException(
          `${patient.fullName} is already checked in${here.a.tokenNo ? ` (token ${here.a.tokenNo})` : ''}`,
        );
    }
    if (dto.visitType === 'follow_up' && !freeReview) {
      const free = (await this.freeReviews(actor, patient._id)).some(
        (r) => !r.memberId || r.memberId === dto.memberId,
      );
      if (!free)
        throw new BadRequestException(
          `A free follow-up needs a consultation with the same doctor in the last ${FREE_REVIEW_DAYS} days`,
        );
    }
    const slot = walkIn
      ? await this.slotModel.create({
          providerId: actor.provider._id,
          ...slotNow(now),
          durationMin: this.visitMinutes(actor),
          status: AppointmentSlotStatus.DESK,
        })
      : await this.claim(actor, dto.date!, dto.time!, member);
    let a: AppointmentDocument;
    try {
      a = await this.appointmentModel.create({
        patientId: patient._id,
        providerId: actor.provider._id,
        slotId: slot._id,
        status: AppointmentStatus.CONFIRMED,
        ...(member && {
          assignedMemberId: member._id,
          assignedName: member.fullName,
        }),
        department: dto.department || member?.department || undefined,
        visitType: dto.visitType,
        walkIn,
        fee: dto.visitType === 'follow_up' ? 0 : this.feeOf(actor, member),
      });
    } catch (err) {
      await this.slotModel
        .updateOne(
          { _id: slot._id, status: AppointmentSlotStatus.BOOKED },
          { $set: { status: AppointmentSlotStatus.OPEN } },
        )
        .exec();
      throw err;
    }
    if (dto.payment) await this.takePayment(actor, a, dto.payment);
    if (walkIn) return this.appointments.arrived(actor.userId, a.id as string);
    await this.appointments.notify(
      a,
      'booking_confirmed',
      'Appointment booked',
      `${actor.provider.name} booked you in for ${dto.date} at ${dto.time}.`,
    );
    return this.appointments.one(
      actor.userId,
      a.id as string,
      AuditAction.PARTNER_APPOINTMENT_UPDATE,
      'booked',
    );
  }

  /** The doctor books the patient's review while they are still in the room. Within 7 days it's free. */
  async reserveReview(actor: PartnerActor, patientId: string, date: string) {
    const memberId = actor.member.id as string;
    const { times } = await this.deskTimes(actor, date, memberId);
    if (!times.length)
      throw new BadRequestException(`No free time on ${date} for a follow-up`);
    const now = slotNow(new Date());
    const soon =
      new Date(`${date}T00:00:00.000Z`).getTime() - now.date.getTime() <=
      FREE_REVIEW_DAYS * DAY_MS;
    return this.book(
      actor,
      {
        patientId,
        memberId,
        date,
        // About the same time of day as this visit.
        time: times.find((t) => t >= now.time) ?? times[0],
        visitType: soon ? 'follow_up' : 'new',
      },
      soon,
    );
  }

  /** The patient with a booking is here: choose the doctor, take the fee, give a token. */
  async checkIn(actor: PartnerActor, id: string, dto: CheckInDto) {
    const { appointment: a } = await this.appointments.load(actor.userId, id);
    if (a.status !== AppointmentStatus.CONFIRMED)
      throw new BadRequestException(
        'Only a confirmed appointment can be checked in',
      );
    const member = await this.doctor(actor, dto.memberId);
    if (member && !a.assignedMemberId?.equals(member._id)) {
      a.assignedMemberId = member._id;
      a.assignedName = member.fullName;
      a.department = member.department ?? a.department;
    }
    a.fee ??= this.feeOf(actor, member ?? (await this.assigned(a)));
    await a.save();
    if (dto.payment) await this.takePayment(actor, a, dto.payment);
    return this.appointments.arrived(actor.userId, id);
  }

  // ── Nurse's station ───────────────────────────────────────────────────────

  async vitals(actor: PartnerActor, id: string) {
    const { appointment: a } = await this.appointments.load(actor.userId, id);
    const v = await this.vitalsModel.findOne({ appointmentId: a._id }).exec();
    return { appointmentId: a.id as string, vitals: v ? visitView(v) : null };
  }

  /** Saves the readings and sends the patient on to the doctor. Can be corrected until the visit ends. */
  async saveVitals(actor: PartnerActor, id: string, dto: SaveVitalsDto) {
    const { appointment: a } = await this.appointments.load(actor.userId, id);
    if (a.status !== AppointmentStatus.CONFIRMED || !a.arrivedAt)
      throw new BadRequestException(
        'Vitals are taken between check-in and the end of the visit',
      );
    const { noKnownAllergies, newAllergies, complaint, ...readings } = dto;
    const taken = Object.fromEntries(
      Object.entries(readings).filter(([, v]) => v !== undefined),
    );
    if (!Object.keys(taken).length)
      throw new BadRequestException('Enter at least one reading');
    if (!!dto.systolic !== !!dto.diastolic)
      throw new BadRequestException('Enter both blood pressure numbers');
    const patientId = a.patientId.toString();
    const added = (newAllergies ?? []).map((s) => s.trim()).filter(Boolean);
    if (added.length) {
      const { recorded } = await this.safety.alerts(actor, patientId);
      const known = new Set(recorded.map((r) => r.substance?.toLowerCase()));
      for (const substance of added)
        if (!known.has(substance.toLowerCase()))
          await this.safety.addAllergy(actor, patientId, { substance });
    } else if (noKnownAllergies)
      await this.safety.confirmNoKnownAllergies(actor, patientId);
    const v = await this.vitalsModel
      .findOneAndReplace(
        { appointmentId: a._id },
        {
          ...taken,
          complaint: complaint ?? '',
          appointmentId: a._id,
          providerId: actor.provider._id,
          providerName: actor.provider.name,
          patientId: a.patientId,
          at: new Date(),
          byName: actor.member.fullName,
        },
        { upsert: true, returnDocument: 'after' },
      )
      .exec();
    const first = !a.vitalsAt;
    a.vitalsAt = new Date();
    await a.save();
    if (first) await this.tellDoctor(a);
    await this.appointments.one(
      actor.userId,
      id,
      AuditAction.PARTNER_APPOINTMENT_UPDATE,
      'vitals',
    );
    return { appointmentId: a.id as string, vitals: visitView(v) };
  }

  async visitFilePdf(actor: PartnerActor, id: string) {
    const { appointment: a } = await this.appointments.load(actor.userId, id);
    const patientId = a.patientId.toString();
    const patient = await this.patients.assertLinked(actor, patientId);
    const [v, desk, alerts, note] = await Promise.all([
      this.vitalsModel.findOne({ appointmentId: a._id }).exec(),
      this.desk.details(actor.provider._id, a.patientId),
      this.safety.alerts(actor, patientId),
      this.noteModel
        .findOne({ appointmentId: a._id, signedAt: { $ne: null } })
        .sort({ signedAt: -1 })
        .exec(),
    ]);
    const allergies = [
      ...alerts.recorded.map((r) => r.substance ?? ''),
      ...alerts.patientReported,
    ].filter(Boolean);
    const buffer = this.documents.visitFilePdf(
      {
        visit: a,
        patientName: patient.fullName,
        ageGender:
          [
            desk.age && `${desk.age} y`,
            desk.gender && desk.gender[0].toUpperCase() + desk.gender.slice(1),
          ]
            .filter(Boolean)
            .join(' · ') || '—',
        hospitalNo: desk.hospitalNo ?? '—',
        allergies:
          allergies.join(', ') ||
          (alerts.noKnownAllergies ? 'No known allergies' : 'Not recorded'),
        vitals: v ? visitView(v) : null,
        note,
      },
      actor.provider,
      await this.documents.brand(actor.provider),
    );
    return { buffer, fileName: `Visit ${patient.fullName}.pdf` };
  }

  /** OPD Token & Walk-In Registration Slip (A4 PDF with letterhead). */
  async tokenSlipPdf(actor: PartnerActor, id: string) {
    const { appointment: a } = await this.appointments.load(actor.userId, id);
    const [patient, slot, desk] = await Promise.all([
      this.patients.assertLinked(actor, a.patientId.toString()),
      this.slotModel.findById(a.slotId).lean().exec(),
      this.desk.details(actor.provider._id, a.patientId),
    ]);
    const date = slot?.date
      ? slot.date.toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);
    const buffer = this.documents.opdTokenPdf(
      {
        tokenNo: a.tokenNo ?? null,
        hospitalNo: desk.hospitalNo ?? null,
        patientName: patient.fullName,
        doctorName: a.assignedName ?? null,
        department: a.department ?? null,
        date,
        time: slot?.time ?? '',
        visitType: a.visitType ?? 'new',
        fee: a.fee ?? null,
        paymentStatus: a.paymentStatus ?? 'unpaid',
        receiptNo: a.receiptNo ?? null,
      },
      actor.provider,
      await this.documents.brand(actor.provider),
    );
    return {
      buffer,
      fileName: `Token ${a.tokenNo != null ? String(a.tokenNo).padStart(2, '0') : patient.fullName}.pdf`,
    };
  }

  // ── Admitting from a visit ────────────────────────────────────────────────

  /** The visit an admission starts from, checked before a bed is taken. */
  async forAdmission(
    actor: PartnerActor,
    id: string,
    patientId: Types.ObjectId | undefined,
  ) {
    const { appointment: a } = await this.appointments.load(actor.userId, id);
    if (!patientId || !a.patientId.equals(patientId))
      throw new BadRequestException('That visit belongs to another patient');
    return a;
  }

  /** The visit's vitals go on the ward chart, and the visit is over. */
  async carryToWard(
    actor: PartnerActor,
    a: AppointmentDocument,
    admissionId: Types.ObjectId,
  ) {
    const v = await this.vitalsModel.findOne({ appointmentId: a._id }).exec();
    if (v)
      await this.wardVitalModel.create({
        providerId: actor.provider._id,
        admissionId,
        at: v.at,
        hr: v.pulse,
        spo2: v.spo2,
        systolic: v.systolic,
        diastolic: v.diastolic,
        tempC: v.tempC,
        source: 'manual',
        byName: `${v.byName} (outpatient)`,
      });
    if (a.status === AppointmentStatus.CONFIRMED) {
      a.status = AppointmentStatus.COMPLETED;
      a.completedAt = new Date();
      await a.save();
    }
    this.live.publish(actor.provider._id, 'appointments');
  }

  // ── The patient's own app ─────────────────────────────────────────────────

  async forPatient(userId: string) {
    const rows = await this.vitalsModel
      .find({ patientId: new Types.ObjectId(userId) })
      .sort({ at: -1 })
      .limit(50)
      .exec();
    return rows.map((v) => ({
      ...visitView(v),
      id: v.id as string,
      place: v.providerName,
    }));
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  /** A hospital's admin runs it; a clinic's admin is its practising doctor. */
  private doctors(actor: PartnerActor) {
    return this.memberModel
      .find({
        providerId: actor.provider._id,
        status: MemberStatus.ACTIVE,
        role: {
          $in:
            actor.orgType === OrgType.CLINIC
              ? [StaffRole.ADMIN, StaffRole.DOCTOR]
              : [StaffRole.DOCTOR],
        },
      })
      .sort({ department: 1, fullName: 1 })
      .exec();
  }

  private async doctor(actor: PartnerActor, id?: string) {
    if (!id) return null;
    const m = (await this.doctors(actor)).find((d) => d.id === id);
    if (!m)
      throw new BadRequestException(
        'That doctor is not active in your organisation',
      );
    return m;
  }

  private async assigned(a: AppointmentDocument) {
    return a.assignedMemberId
      ? this.memberModel.findById(a.assignedMemberId).exec()
      : null;
  }

  private feeOf(actor: PartnerActor, m: PartnerMemberDocument | null): number {
    return m?.consultationFee ?? actor.provider.consultationFee ?? 0;
  }

  private visitMinutes(actor: PartnerActor): number {
    return actor.provider.schedule?.slotDurationMin ?? 15;
  }

  /** Every visit booked for a day, with its time. */
  private async onDay(actor: PartnerActor, date: Date) {
    const slots = await this.slotModel
      .find({ providerId: actor.provider._id, date })
      .exec();
    const byId = new Map(slots.map((s) => [s.id as string, s]));
    const rows = await this.appointmentModel
      .find({ slotId: { $in: slots.map((s) => s._id) } })
      .exec();
    return rows.map((a) => ({ a, slot: byId.get(a.slotId.toString())! }));
  }

  /** Consultations recent enough for a free review, by doctor. */
  private async freeReviews(actor: PartnerActor, patientId: Types.ObjectId) {
    const window = FREE_REVIEW_DAYS * DAY_MS;
    const rows = await this.appointmentModel
      .find({
        providerId: actor.provider._id,
        patientId,
        status: AppointmentStatus.COMPLETED,
        completedAt: { $gte: new Date(Date.now() - window) },
        visitType: { $ne: 'follow_up' },
      })
      .sort({ completedAt: -1 })
      .exec();
    return rows.map((a) => ({
      memberId: a.assignedMemberId?.toString() ?? null,
      doctor: a.assignedName ?? null,
      until: new Date(a.completedAt!.getTime() + window).toISOString(),
    }));
  }

  private async claim(
    actor: PartnerActor,
    date: string,
    time: string,
    member: PartnerMemberDocument | null,
  ) {
    const gone = () =>
      new ConflictException('That time has gone. Pick another');
    const free = await this.deskTimes(
      actor,
      date,
      member?.id as string | undefined,
    );
    if (!free.times.includes(time)) throw gone();
    const at = {
      providerId: actor.provider._id,
      date: new Date(`${date}T00:00:00.000Z`),
      time,
    };
    const open = await this.slotModel
      .findOneAndUpdate(
        { ...at, status: AppointmentSlotStatus.OPEN },
        { $set: { status: AppointmentSlotStatus.BOOKED } },
        { returnDocument: 'after' },
      )
      .exec();
    if (open) return open;
    if (!member || (await this.doctors(actor)).length < 2) throw gone();
    // Another doctor has the published slot; this one is free at the same time.
    return this.slotModel.create({
      ...at,
      durationMin: this.visitMinutes(actor),
      status: AppointmentSlotStatus.DESK,
    });
  }

  private async takePayment(
    actor: PartnerActor,
    a: AppointmentDocument,
    payment: VisitPaymentDto,
  ) {
    if (a.paymentStatus === 'paid')
      throw new BadRequestException('This visit is already paid');
    if (!a.fee) return;
    const receipt = await this.receipts.create(actor, {
      patientId: a.patientId.toString(),
      memberId: a.assignedMemberId?.toString(),
      description: `Consultation${a.assignedName ? `, ${a.assignedName}` : ''}`,
      parts: [
        {
          method: payment.method,
          amount: a.fee,
          reference: payment.reference,
        },
      ],
    });
    a.paymentStatus = 'paid';
    a.receiptNo = receipt.receiptNo;
    await a.save();
  }

  private async tellDoctor(a: AppointmentDocument) {
    const m = await this.assigned(a);
    if (!m) return;
    await this.notifications
      .create(m.userId.toString(), {
        trigger: 'partner_visit_ready',
        category: 'general',
        title: 'Patient ready',
        message: `Token ${a.tokenNo ?? '—'} is ready to be seen.`,
        lockScreenText: 'Patient ready',
        actionLabel: 'Open',
        actionRoute: '/partner/appointments',
        actionParams: { appointmentId: a.id as string },
      })
      .catch(() => undefined);
  }
}
