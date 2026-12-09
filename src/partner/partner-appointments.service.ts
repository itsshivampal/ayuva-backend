import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomBytes } from 'node:crypto';
import {
  Appointment,
  AppointmentDocument,
  AppointmentStatus,
} from '../core/appointments/schemas/appointment.schema';
import { ProviderCategory } from '../core/providers/schemas/provider.schema';
import { User, UserDocument } from '../core/users/schemas/user.schema';
import {
  LabCatalogItem,
  LabCatalogItemDocument,
} from './lab/schemas/lab-catalog-item.schema';
import {
  LabOrderDocument,
  LabOrderStatus,
  PartnerLabOrder,
} from './lab/schemas/lab-order.schema';
import {
  AppointmentSlot,
  AppointmentSlotDocument,
  AppointmentSlotStatus,
} from '../core/providers/schemas/appointment-slot.schema';
import { ReminderQueueService } from '../notifications/queue/reminder-queue.service';
import { AppNotificationsService } from '../notifications/app-notifications.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { AuditAction } from '../audit-log/schemas/audit-log.schema';
import { isSlotInPast } from '../common/utils/slot-time.util';
import { PartnerContextService } from './partner-context.service';
import { PartnerRecordsService } from './partner-records.service';
import { PartnerAppointmentsQueryDto, PartnerBookDto } from './dto/partner.dto';
import { SharingService } from '../core/sharing/sharing.service';
import { LiveBus } from '../common/live/live-bus.service';
import {
  MemberStatus,
  PartnerMember,
  PartnerMemberDocument,
} from './staff/schemas/partner-member.schema';
import { PartnerPatientsService } from './clinical/partner-patients.service';
import { PartnerCounter, PartnerCounterDocument } from './clinical/schemas/partner-counter.schema';
import { dayKey, slotNow } from './hospital/clock';
import type { PartnerActor } from './rbac/partner-perm.guard';
import {
  Referral,
  ReferralDocument,
  ReferralStatus,
} from './referrals/schemas/referral.schema';

/** P05 — appointment management. Slot/status changes are the same records the patient app and admin panel read, so they sync in real time. */
@Injectable()
export class PartnerAppointmentsService {
  constructor(
    @InjectModel(Appointment.name) private readonly appointmentModel: Model<AppointmentDocument>,
    @InjectModel(AppointmentSlot.name) private readonly slotModel: Model<AppointmentSlotDocument>,
    @InjectModel(PartnerMember.name) private readonly memberModel: Model<PartnerMemberDocument>,
    @InjectModel(Referral.name) private readonly referralModel: Model<ReferralDocument>,
    @InjectModel(PartnerCounter.name) private readonly counterModel: Model<PartnerCounterDocument>,
    @InjectModel(PartnerLabOrder.name) private readonly labOrderModel: Model<LabOrderDocument>,
    @InjectModel(LabCatalogItem.name) private readonly labCatalogModel: Model<LabCatalogItemDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly patients: PartnerPatientsService,
    private readonly context: PartnerContextService,
    private readonly records: PartnerRecordsService,
    private readonly reminders: ReminderQueueService,
    private readonly notifications: AppNotificationsService,
    private readonly audit: AuditLogService,
    private readonly sharing: SharingService,
    private readonly live: LiveBus,
  ) {}

  async list(userId: string, query: PartnerAppointmentsQueryDto) {
    const { provider, member } = await this.context.requireLiveContext(userId);
    const appointments = await this.appointmentModel
      .find({ providerId: provider._id, ...(query.mine && { assignedMemberId: member._id }) })
      .sort({ createdAt: -1 })
      .exec();
    const slots = await this.slotModel
      .find({ _id: { $in: appointments.map((a) => a.slotId) } })
      .exec();
    const slotById = new Map(slots.map((s) => [s.id, s]));

    const dayStart = slotNow(new Date()).date;
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);
    const slotOf = (a: AppointmentDocument) => slotById.get(a.slotId.toString());

    const filtered = appointments.filter((a) => {
      const s = slotOf(a);
      switch (query.scope) {
        case 'incoming':
          return a.status === AppointmentStatus.REQUESTED;
        case 'today':
          return (
            !!s && s.date >= dayStart && s.date < dayEnd &&
            [AppointmentStatus.CONFIRMED, AppointmentStatus.COMPLETED].includes(a.status)
          );
        case 'waiting':
          return (
            !!s && s.date >= dayStart && s.date < dayEnd &&
            a.status === AppointmentStatus.CONFIRMED && !!a.arrivedAt
          );
        case 'upcoming':
          return a.status === AppointmentStatus.CONFIRMED && !!s && s.date >= dayEnd;
        case 'completed':
          return a.status === AppointmentStatus.COMPLETED;
        default:
          return true;
      }
    });

    const described = await this.records.describeAppointments(filtered, slotById);
    return described.sort(
      (a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time),
    );
  }

  /** Assigns the visit to a practitioner (and department) — hospital OPD / multi-doctor clinics. */
  async assign(userId: string, id: string, memberId: string | null | undefined, department?: string) {
    const { appointment, providerId } = await this.load(userId, id);
    if (memberId === null) {
      appointment.assignedMemberId = undefined;
      appointment.assignedName = undefined;
    } else if (memberId) {
      const member = Types.ObjectId.isValid(memberId)
        ? await this.memberModel.findOne({ _id: memberId, providerId, status: MemberStatus.ACTIVE })
        : null;
      if (!member) throw new BadRequestException('That staff member is not active in your organisation');
      appointment.assignedMemberId = member._id;
      appointment.assignedName = member.fullName;
      if (!department && member.department) appointment.department = member.department;
      if (member.userId.toString() !== userId) {
        await this.notifications
          .create(member.userId.toString(), {
            trigger: 'partner_appointment_assignment',
            category: 'general',
            title: 'Appointment assigned to you',
            message: 'A patient visit was assigned to you — open Appointments for details.',
            lockScreenText: 'New assignment',
            actionLabel: 'Open',
            actionRoute: '/partner/appointments',
            actionParams: { appointmentId: appointment.id },
          })
          .catch(() => undefined);
      }
    }
    if (department !== undefined) appointment.department = department.trim() || undefined;
    await appointment.save();
    return this.one(userId, id, AuditAction.PARTNER_APPOINTMENT_UPDATE, 'assigned');
  }

  async accept(userId: string, id: string) {
    const { appointment } = await this.load(userId, id);
    if (appointment.status !== AppointmentStatus.REQUESTED) {
      throw new BadRequestException('Only a requested booking can be accepted');
    }
    appointment.status = AppointmentStatus.CONFIRMED;
    await appointment.save();
    await this.notify(appointment, 'booking_confirmed', 'Booking confirmed', 'Your appointment was accepted.');
    return this.one(userId, id, AuditAction.PARTNER_APPOINTMENT_UPDATE, 'accepted');
  }

  async reject(userId: string, id: string, reason?: string) {
    const { appointment } = await this.load(userId, id);
    if (![AppointmentStatus.REQUESTED, AppointmentStatus.CONFIRMED].includes(appointment.status)) {
      throw new BadRequestException('This appointment can no longer be rejected');
    }
    appointment.status = AppointmentStatus.CANCELLED_BY_PROVIDER;
    appointment.cancelledAt = new Date();
    appointment.rejectionReason = reason;
    await appointment.save();
    await this.releaseSlot(appointment.slotId);
    // People on the waitlist hear about the freed time.
    this.live.slotOpened(appointment.slotId.toString());
    await this.reminders.cancelAppointmentReminder(appointment.id);
    await this.reminders.cancelFollowUpReminder(appointment.id);
    // "This visit" record access ends with the visit.
    await this.sharing.revokeForAppointment(appointment.id, 'appointment_rejected_by_partner');
    await this.notify(
      appointment,
      'booking_changed',
      'Appointment declined',
      reason ? `Your provider could not take this booking: ${reason}` : 'Your provider could not take this booking.',
    );
    return this.one(userId, id, AuditAction.PARTNER_APPOINTMENT_UPDATE, 'rejected');
  }

  async reschedule(userId: string, id: string, newSlotId: string) {
    const { appointment, providerId } = await this.load(userId, id);
    if (![AppointmentStatus.REQUESTED, AppointmentStatus.CONFIRMED].includes(appointment.status)) {
      throw new BadRequestException('Only an active appointment can be rescheduled');
    }
    if (newSlotId === appointment.slotId.toString()) {
      throw new BadRequestException('newSlotId must differ from the current slot');
    }
    const newSlot = await this.claimSlot(providerId, newSlotId);
    const oldSlotId = appointment.slotId;
    appointment.slotId = newSlot._id;
    await appointment.save();
    await this.releaseSlot(oldSlotId);
    this.live.slotOpened(oldSlotId.toString());
    await this.sharing.syncVisitExpiry(appointment.id);

    await this.reminders.cancelAppointmentReminder(appointment.id);
    await this.reminders.cancelFollowUpReminder(appointment.id);
    await this.notify(
      appointment,
      'booking_changed',
      'Appointment rescheduled',
      `Your appointment moved to ${newSlot.date.toISOString().slice(0, 10)} at ${newSlot.time}.`,
    );
    return this.one(userId, id, AuditAction.PARTNER_APPOINTMENT_UPDATE, 'rescheduled');
  }

  /** Shift a delayed doctor's open/confirmed slots forward by +15 or +30 mins on a date. */
  async shiftSchedule(
    userId: string,
    dto: { minutes: 15 | 30; date?: string; memberId?: string },
  ) {
    const provider = await this.context.requireLive(userId);
    const dayStr = dto.date ?? new Date().toISOString().slice(0, 10);
    const dayStart = new Date(`${dayStr}T00:00:00.000Z`);
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);

    const appts = await this.appointmentModel
      .find({
        providerId: provider._id,
        status: { $in: [AppointmentStatus.CONFIRMED, AppointmentStatus.REQUESTED] },
        ...(dto.memberId && Types.ObjectId.isValid(dto.memberId)
          ? { assignedMemberId: new Types.ObjectId(dto.memberId) }
          : {}),
      })
      .exec();

    const apptSlotIds = new Set(appts.map((a) => a.slotId.toString()));
    const slots = await this.slotModel
      .find({
        providerId: provider._id,
        date: { $gte: dayStart, $lt: dayEnd },
        ...(dto.memberId
          ? { _id: { $in: [...apptSlotIds].map((id) => new Types.ObjectId(id)) } }
          : { status: { $in: [AppointmentSlotStatus.OPEN, AppointmentSlotStatus.BOOKED, AppointmentSlotStatus.DESK] } }),
      })
      .exec();

    const addMins = (hhmm: string, delta: number) => {
      const [h, m] = hhmm.split(':').map(Number);
      const total = Math.min(23 * 60 + 55, (h || 0) * 60 + (m || 0) + delta);
      return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    };

    let shiftedSlots = 0;
    const slotNewTime = new Map<string, string>();
    for (const s of slots) {
      const nextTime = addMins(s.time, dto.minutes);
      if (nextTime !== s.time) {
        s.time = nextTime;
        await s.save();
        shiftedSlots += 1;
        slotNewTime.set(s.id, nextTime);
      }
    }

    let notified = 0;
    for (const a of appts) {
      const newTime = slotNewTime.get(a.slotId.toString());
      if (!newTime) continue;
      notified += 1;
      await this.notify(
        a,
        'booking_changed',
        `Schedule shifted +${dto.minutes} min`,
        `Your appointment with ${a.assignedName ?? provider.name} on ${dayStr} has moved to ${newTime} (+${dto.minutes} min).`,
      );
    }
    this.live.publish(provider._id, 'appointments');
    return { shiftedSlots, notified, minutes: dto.minutes, date: dayStr };
  }

  /**
   * The desk marks the patient as arrived: the patient's open app updates at
   * once over its live connection, and a push says they're checked in.
   */
  async arrived(userId: string, id: string) {
    const provider = await this.context.requireLive(userId);
    const { appointment } = await this.load(userId, id);
    if (appointment.status !== AppointmentStatus.CONFIRMED) {
      throw new BadRequestException('Only a confirmed appointment can be checked in');
    }
    if (!appointment.arrivedAt) {
      appointment.arrivedAt = new Date();
      const counter = await this.counterModel
        .findOneAndUpdate(
          { providerId: appointment.providerId, key: `token:${dayKey(appointment.arrivedAt)}` },
          { $inc: { seq: 1 } },
          { upsert: true, new: true },
        )
        .lean()
        .exec();
      appointment.tokenNo = counter.seq;
      await appointment.save();
    }
    if (provider.type === ProviderCategory.DIAGNOSTIC) {
      const exists = await this.labOrderModel.exists({
        providerId: provider._id,
        appointmentId: appointment._id,
      });
      if (!exists) {
        const [patient, activeTests] = await Promise.all([
          this.userModel.findById(appointment.patientId).select('fullName').lean().exec(),
          this.labCatalogModel.find({ providerId: provider._id, active: true }).exec(),
        ]);
        const reason = (appointment.reason ?? '').trim();
        let matched = reason
          ? activeTests.filter(
              (t) =>
                t.name.trim().toLowerCase() === reason.toLowerCase() ||
                t.code.trim().toLowerCase() === reason.toLowerCase() ||
                reason.toLowerCase().includes(t.name.trim().toLowerCase()),
            )
          : [];
        if (!matched.length && activeTests.length) matched = [activeTests[0]];
        const items: Array<{
          testId: Types.ObjectId;
          code: string;
          name: string;
          category: string;
          price: number;
          sampleType?: string;
          tatHours: number;
        }> = matched.length
          ? matched.map((t) => ({
              testId: t._id,
              code: t.code,
              name: t.name,
              category: t.category,
              price: t.price,
              sampleType: t.sampleType,
              tatHours: t.tatHours,
            }))
          : [
              {
                testId: new Types.ObjectId(),
                code: 'TEST',
                name: reason || 'Diagnostic Test',
                category: 'pathology',
                price: appointment.fee ?? 0,
                tatHours: 24,
              },
            ];
        const now = new Date();
        const subtotal = items.reduce((s, i) => s + i.price, 0);
        const day = now.toISOString().slice(2, 10).replace(/-/g, '');
        const orderNo = `LAB-${day}-${randomBytes(2).toString('hex').toUpperCase()}`;
        await this.labOrderModel.create({
          orderNo,
          providerId: provider._id,
          patientId: appointment.patientId,
          patientName: patient?.fullName ?? 'Patient',
          items,
          subtotal,
          total: subtotal,
          source: 'appointment',
          appointmentId: appointment._id,
          sampleCollection: { type: 'lab' },
          priority: 'routine',
          status: LabOrderStatus.ORDERED,
          payment: { status: appointment.paymentStatus === 'paid' ? 'paid' : 'unpaid' },
          notes: reason ? `Checked in from appointment: ${reason}` : 'Checked in from appointment',
          statusHistory: [{ at: now, status: LabOrderStatus.ORDERED, note: 'Checked in at reception' }],
        });
        this.live.publish(provider._id, 'lab');
      }
    }
    this.live.toPatient(appointment.patientId.toString(), {
      t: 'visit',
      appointmentId: appointment.id,
      state: 'arrived',
      at: appointment.arrivedAt.toISOString(),
    });
    await this.notify(
      appointment,
      'booking_changed',
      'You’re checked in',
      `${appointment.tokenNo ? `Your token is ${appointment.tokenNo}. ` : ''}Please wait to be called.`,
    );
    return this.one(userId, id, AuditAction.PARTNER_APPOINTMENT_UPDATE, 'arrived');
  }

  async complete(userId: string, id: string) {
    const { appointment } = await this.load(userId, id);
    if (appointment.status !== AppointmentStatus.CONFIRMED) {
      throw new BadRequestException('Only a confirmed appointment can be completed');
    }
    appointment.status = AppointmentStatus.COMPLETED;
    appointment.completedAt = new Date();
    await appointment.save();
    return this.one(userId, id, AuditAction.PARTNER_APPOINTMENT_UPDATE, 'completed');
  }

  /**
   * Books a linked patient straight into an open slot: the inline scheduler in
   * the referral and dashboard drawers. A referral the booking answers gets a
   * "scheduled" entry in its history, which the referring doctor sees.
   */
  async book(actor: PartnerActor, dto: PartnerBookDto) {
    const patient = await this.patients.assertLinked(actor, dto.patientId);
    let referral: ReferralDocument | null = null;
    if (dto.referralId) {
      referral = Types.ObjectId.isValid(dto.referralId)
        ? await this.referralModel.findOne({
            _id: dto.referralId,
            toProviderId: actor.provider._id,
            patientId: patient._id,
          })
        : null;
      if (!referral) throw new NotFoundException('Referral not found');
      if (![ReferralStatus.SENT, ReferralStatus.ACCEPTED].includes(referral.status))
        throw new BadRequestException(`This referral is ${referral.status}, so it can't be scheduled`);
    }
    let member: PartnerMemberDocument | null = null;
    if (dto.memberId) {
      member = await this.memberModel.findOne({
        _id: dto.memberId,
        providerId: actor.provider._id,
        status: MemberStatus.ACTIVE,
      });
      if (!member) throw new BadRequestException('That staff member is not active in your organisation');
    }
    const slot = await this.claimSlot(actor.provider._id, dto.slotId);
    let appointment: AppointmentDocument;
    try {
      appointment = await this.appointmentModel.create({
        patientId: patient._id,
        providerId: actor.provider._id,
        slotId: slot._id,
        status: AppointmentStatus.CONFIRMED,
        ...(member && { assignedMemberId: member._id, assignedName: member.fullName }),
        department: dto.department?.trim() || referral?.department || member?.department || undefined,
      });
    } catch (err) {
      await this.releaseSlot(slot._id);
      throw err;
    }
    const when = `${slot.date.toISOString().slice(0, 10)} at ${slot.time}`;
    await this.notify(appointment, 'booking_confirmed', 'Appointment booked', `${actor.provider.name} booked you in for ${when}.`);
    if (referral) {
      referral.history.push({
        at: new Date(),
        status: 'scheduled',
        byName: actor.member.fullName,
        note: `Appointment booked for ${when}`,
      });
      await referral.save();
      this.live.publish(referral.fromProviderId, 'referrals');
      this.live.publish(actor.provider._id, 'referrals');
    }
    return this.one(
      actor.userId,
      appointment.id,
      AuditAction.PARTNER_APPOINTMENT_UPDATE,
      referral ? 'booked_from_referral' : 'booked',
    );
  }

  async scheduleFollowUp(userId: string, id: string, slotId: string) {
    const { appointment, providerId } = await this.load(userId, id);
    if (appointment.status !== AppointmentStatus.COMPLETED) {
      throw new BadRequestException('Follow-ups can be scheduled from a completed visit');
    }
    const slot = await this.claimSlot(providerId, slotId);
    let followUp: AppointmentDocument;
    try {
      followUp = await this.appointmentModel.create({
        patientId: appointment.patientId,
        providerId: appointment.providerId,
        slotId: slot._id,
        status: AppointmentStatus.CONFIRMED,
        followUpOfId: appointment._id,
      });
    } catch (err) {
      await this.releaseSlot(slot._id);
      throw err;
    }
    await this.notify(
      followUp,
      'booking_confirmed',
      'Follow-up scheduled',
      `Follow-up booked for ${slot.date.toISOString().slice(0, 10)} at ${slot.time}.`,
    );
    return this.one(userId, followUp.id, AuditAction.PARTNER_APPOINTMENT_UPDATE, 'follow_up_scheduled');
  }

  async load(userId: string, id: string) {
    const provider = await this.context.requireLive(userId);
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Appointment not found');
    const appointment = await this.appointmentModel.findOne({ _id: id, providerId: provider._id });
    if (!appointment) throw new NotFoundException('Appointment not found');
    return { appointment, providerId: provider._id };
  }

  private async claimSlot(providerId: Types.ObjectId, slotId: string) {
    if (!Types.ObjectId.isValid(slotId)) throw new NotFoundException('Slot not found');
    const slot = await this.slotModel.findOneAndUpdate(
      { _id: slotId, providerId, status: AppointmentSlotStatus.OPEN },
      { $set: { status: AppointmentSlotStatus.BOOKED } },
      { returnDocument: 'after' },
    );
    if (!slot) throw new ConflictException('That slot is no longer available');
    if (isSlotInPast(slot.date, slot.time)) {
      await this.releaseSlot(slot._id);
      throw new BadRequestException('That time has already passed — pick a later slot');
    }
    return slot;
  }

  private releaseSlot(slotId: Types.ObjectId) {
    return this.slotModel
      .updateOne(
        { _id: slotId, status: AppointmentSlotStatus.BOOKED },
        { $set: { status: AppointmentSlotStatus.OPEN } },
      )
      .exec();
  }

  notify(appointment: AppointmentDocument, trigger: string, title: string, message: string) {
    return this.notifications
      .create(appointment.patientId.toString(), {
        trigger,
        category: 'appointments',
        title,
        message,
        lockScreenText: title,
        actionRoute: '/appointments',
        actionParams: { appointmentId: appointment.id },
      })
      .catch(() => undefined);
  }

  async one(userId: string, id: string, action: AuditAction, change: string) {
    const provider = await this.context.requireLive(userId);
    const appointment = await this.appointmentModel.findById(id);
    if (!appointment) throw new NotFoundException('Appointment not found');
    const slot = await this.slotModel.findById(appointment.slotId);
    this.live.publish(provider._id, 'appointments');
    await this.audit.record({
      actorId: userId,
      action,
      targetType: 'Appointment',
      targetId: id,
      metadata: { change, providerId: provider.id },
    });
    const [described] = await this.records.describeAppointments(
      [appointment],
      new Map(slot ? [[slot.id, slot]] : []),
    );
    return described;
  }
}
