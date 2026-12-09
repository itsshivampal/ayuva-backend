import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  CredentialDocType,
  Provider,
  ProviderDocument,
} from '../core/providers/schemas/provider.schema';
import {
  Appointment,
  AppointmentDocument,
  AppointmentStatus,
} from '../core/appointments/schemas/appointment.schema';
import {
  AppointmentSlot,
  AppointmentSlotDocument,
  AppointmentSlotStatus,
} from '../core/providers/schemas/appointment-slot.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionStatus,
} from '../core/payments/schemas/transaction.schema';
import { AdminProvidersService } from '../admin/providers/admin-providers.service';
import { ProviderScheduleDto } from '../admin/providers/dto/provider-schedule.dto';
import { BlockedDateDto } from '../admin/providers/dto/blocked-date.dto';
import { PartnerContextService } from './partner-context.service';
import { PartnerRecordsService } from './partner-records.service';
import { UpdatePartnerProfileDto } from './dto/partner.dto';
import { StaffRole, roleLabel } from './rbac/partner-permissions';
import { registrationStateOf } from './staff/registration-status';

/** Appointments in these states no longer hold their slot. */
const CLOSED_APPOINTMENT_STATUSES = [
  AppointmentStatus.CANCELLED_BY_PATIENT,
  AppointmentStatus.CANCELLED_BY_PROVIDER,
  AppointmentStatus.REFUNDED,
];

const EDITABLE_FIELDS = [
  'name',
  'specialty',
  'qualifications',
  'languages',
  'experienceYears',
  'consultationFee',
  'videoConsultEnabled',
  'videoConsultFee',
  'bio',
  'phone',
  'profileImageUrl',
  'requiresApproval',
  'locations',
  'departments',
  'insurancePanel',
  'inHouseDoctorsEnabled',
] as const;

@Injectable()
export class PartnerProfileService {
  constructor(
    @InjectModel(Provider.name) private readonly providerModel: Model<ProviderDocument>,
    @InjectModel(Appointment.name) private readonly appointmentModel: Model<AppointmentDocument>,
    @InjectModel(AppointmentSlot.name) private readonly slotModel: Model<AppointmentSlotDocument>,
    @InjectModel(Transaction.name) private readonly txModel: Model<TransactionDocument>,
    private readonly context: PartnerContextService,
    private readonly adminProviders: AdminProvidersService,
    private readonly records: PartnerRecordsService,
  ) {}

  /**
   * Profile plus who is signed in: their role inside the organisation and the
   * effective permissions the portal renders its sidebar from. Works while
   * the organisation is still awaiting verification.
   */
  async getMe(userId: string) {
    const ctx = await this.context.resolve(userId);
    const m = ctx.member;
    return {
      ...this.toProfile(ctx.provider),
      orgType: ctx.orgType,
      membership: {
        id: m.id,
        role: m.role,
        roleLabel: roleLabel(ctx.orgType, m.role),
        isOwner: m.isOwner,
        fullName: m.fullName,
        email: m.email,
        title: m.title ?? null,
        department: m.department ?? null,
        registrationNumber: m.registrationNumber ?? null,
        // Prescription signing stays locked until this is 'verified'.
        registration: registrationStateOf(m, ctx.provider),
        phone: m.phone ?? null,
        dutySchedule: (m.dutySchedule ?? []).map((b) => ({
          day: b.day,
          start: b.start,
          end: b.end,
        })),
        onDuty: m.onDuty ?? false,
        dutyStatusAt: m.dutyStatusAt?.toISOString() ?? null,
        permissions: ctx.permissions,
        // The member's own portal preferences (imaging layouts, macros…).
        preferences: m.preferences ?? {},
      },
    };
  }

  /** P01: licence / registration documents — viewable and uploadable while still pending. */
  async credentials(userId: string) {
    const ctx = await this.context.resolve(userId);
    return this.adminProviders.listCredentials(ctx.provider.id as string);
  }

  async addCredential(
    userId: string,
    file: Express.Multer.File | undefined,
    docType: CredentialDocType,
  ) {
    const ctx = await this.context.resolve(userId);
    if (ctx.role !== StaffRole.ADMIN) {
      throw new ForbiddenException(
        'Only an organisation admin can submit verification documents',
      );
    }
    return this.adminProviders.addCredential(ctx.provider.id as string, file, docType, {
      userId,
      role: 'partner',
    });
  }

  async updateProfile(userId: string, dto: UpdatePartnerProfileDto) {
    const provider = await this.context.requireLive(userId);
    for (const key of EDITABLE_FIELDS) {
      if (dto[key] !== undefined) {
        provider.set(
          key,
          key === 'departments'
            ? [
                ...new Set(
                  (dto.departments ?? []).map((d) => d.trim()).filter(Boolean),
                ),
              ]
            : dto[key],
        );
      }
    }
    await provider.save();
    return this.getMe(userId);
  }

  async updateSchedule(userId: string, dto: ProviderScheduleDto) {
    const provider = await this.context.requireLive(userId);
    await this.adminProviders.updateSchedule(provider.id, dto);
    return this.getMe(userId);
  }

  async addBlockedDate(userId: string, dto: BlockedDateDto) {
    const provider = await this.context.requireLive(userId);
    await this.adminProviders.addBlockedDate(provider.id, dto);
    return this.getMe(userId);
  }

  async removeBlockedDate(userId: string, date: string) {
    const provider = await this.context.requireLive(userId);
    await this.adminProviders.removeBlockedDate(provider.id, date);
    return this.getMe(userId);
  }

  /** Upcoming open slots — targets when rescheduling or scheduling a follow-up. */
  async openSlots(userId: string, from?: string) {
    const provider = await this.context.requireLive(userId);
    const start = from ? new Date(from) : this.startOfTodayUtc();
    const slots = await this.slotModel
      .find({
        providerId: provider._id,
        status: AppointmentSlotStatus.OPEN,
        date: { $gte: start },
      })
      .sort({ date: 1, time: 1 })
      .limit(200)
      .exec();
    return slots.map((s) => ({
      id: s.id,
      date: s.date.toISOString().slice(0, 10),
      time: s.time,
      durationMin: s.durationMin,
    }));
  }

  /** Every slot on one day — open, booked and blocked — for the slot manager. */
  async daySlots(userId: string, dateIso: string) {
    const provider = await this.context.requireLive(userId);
    const start = new Date(`${dateIso}T00:00:00.000Z`);
    if (Number.isNaN(start.getTime())) {
      throw new BadRequestException('date must be YYYY-MM-DD');
    }
    const end = new Date(start.getTime() + 86_400_000);
    const slots = await this.slotModel
      .find({ providerId: provider._id, date: { $gte: start, $lt: end } })
      .sort({ time: 1 })
      .exec();
    const appointments = await this.appointmentModel
      .find({
        slotId: { $in: slots.map((s) => s._id) },
        status: { $nin: CLOSED_APPOINTMENT_STATUSES },
      })
      .select('slotId status assignedName')
      .exec();
    const bookingBySlot = new Map(appointments.map((a) => [a.slotId.toString(), a]));
    return {
      date: dateIso,
      dateBlockedReason: provider.blockedDates.find(
        (b) => b.date.toISOString().slice(0, 10) === dateIso,
      )?.reason,
      slots: slots
        .filter((s) => s.status !== AppointmentSlotStatus.DESK || bookingBySlot.has(s.id))
        .map((s) => {
        const booking = bookingBySlot.get(s.id);
        return {
          id: s.id,
          time: s.time,
          durationMin: s.durationMin,
          status: s.status === AppointmentSlotStatus.DESK ? AppointmentSlotStatus.BOOKED : s.status,
          blockedReason: s.blockedReason,
          appointmentStatus: booking?.status,
          assignedName: booking?.assignedName,
        };
      }),
    };
  }

  /** Close one open slot to new bookings, or reopen a slot that was closed. Booked slots are never touched. */
  async setSlotBlocked(userId: string, slotId: string, blocked: boolean, reason?: string) {
    const provider = await this.context.requireLive(userId);
    if (!Types.ObjectId.isValid(slotId)) throw new NotFoundException('Slot not found');
    const slot = await this.slotModel.findOne({ _id: slotId, providerId: provider._id });
    if (!slot) throw new NotFoundException('Slot not found');
    if (slot.status === AppointmentSlotStatus.BOOKED) {
      throw new ConflictException('This slot has a booking — reschedule or cancel the appointment instead');
    }
    if (blocked) {
      slot.status = AppointmentSlotStatus.BLOCKED;
      slot.blockedReason = reason?.trim() || 'Closed by provider';
      slot.manuallyBlocked = true;
    } else {
      const day = slot.date.toISOString().slice(0, 10);
      if (provider.blockedDates.some((b) => b.date.toISOString().slice(0, 10) === day)) {
        throw new ConflictException('This whole day is blocked — unblock the date first');
      }
      slot.status = AppointmentSlotStatus.OPEN;
      slot.set('blockedReason', undefined);
      slot.set('manuallyBlocked', undefined);
    }
    await slot.save();
    return { id: slot.id, status: slot.status, blockedReason: slot.blockedReason };
  }

  /** P03 dashboard: today's appointments, pending items, recent shared reports. */
  async dashboard(userId: string) {
    const provider = await this.context.requireLive(userId);
    const dayStart = this.startOfTodayUtc();
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);
    const monthStart = new Date(Date.UTC(dayStart.getUTCFullYear(), dayStart.getUTCMonth(), 1));

    const appointments = await this.appointmentModel.find({ providerId: provider._id }).exec();
    const slots = await this.slotModel
      .find({ _id: { $in: appointments.map((a) => a.slotId) } })
      .exec();
    const slotById = new Map(slots.map((s) => [s.id, s]));

    const todays = appointments.filter((a) => {
      const s = slotById.get(a.slotId.toString());
      return (
        !!s &&
        s.date >= dayStart &&
        s.date < dayEnd &&
        [
          AppointmentStatus.CONFIRMED,
          AppointmentStatus.REQUESTED,
          AppointmentStatus.COMPLETED,
        ].includes(a.status)
      );
    });
    const pending = appointments.filter((a) => a.status === AppointmentStatus.REQUESTED);
    const upcoming = appointments.filter((a) => {
      const s = slotById.get(a.slotId.toString());
      return a.status === AppointmentStatus.CONFIRMED && !!s && s.date >= dayEnd;
    });
    const completedThisMonth = appointments.filter(
      (a) =>
        a.status === AppointmentStatus.COMPLETED &&
        !!a.completedAt &&
        a.completedAt >= monthStart,
    );

    const revenue = await this.txModel.aggregate<{ total: number }>([
      {
        $match: {
          providerId: provider._id,
          status: TransactionStatus.SUCCESSFUL,
          paidAt: { $gte: monthStart },
        },
      },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]);

    return {
      provider: { id: provider.id, name: provider.name, status: provider.status },
      kpis: {
        todayCount: todays.length,
        pendingRequests: pending.length,
        upcomingCount: upcoming.length,
        completedThisMonth: completedThisMonth.length,
        revenueThisMonth: revenue[0]?.total ?? 0,
      },
      todaysAppointments: await this.records.describeAppointments(todays, slotById),
      pendingRequests: await this.records.describeAppointments(pending.slice(0, 5), slotById),
      recentSharedReports: await this.records.recentShares(provider.id, 5),
    };
  }

  private startOfTodayUtc(): Date {
    const d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    return d;
  }

  private toProfile(p: ProviderDocument) {
    return {
      id: p.id,
      name: p.name,
      type: p.type,
      status: p.status,
      verificationNotes: p.verificationNotes,
      verifiedAt: p.verifiedAt?.toISOString(),
      email: p.email,
      phone: p.phone,
      registrationNumber: p.registrationNumber,
      specialty: p.specialty,
      qualifications: p.qualifications ?? [],
      languages: p.languages,
      experienceYears: p.experienceYears,
      insurancePanel: p.insurancePanel ?? [],
      consultationFee: p.consultationFee,
      videoConsultEnabled: p.videoConsultEnabled ?? false,
      videoConsultFee: p.videoConsultFee,
      bio: p.bio,
      profileImageUrl: p.profileImageUrl,
      requiresApproval: p.requiresApproval ?? false,
      locations: p.locations,
      departments: p.departments ?? [],
      platformFeePercent: p.platformFeePercent ?? null,
      inHouseDoctorsEnabled: p.inHouseDoctorsEnabled ?? false,
      rating: p.rating,
      schedule: p.schedule
        ? {
            workingDays: p.schedule.workingDays,
            startTime: p.schedule.startTime,
            endTime: p.schedule.endTime,
            slotDurationMin: p.schedule.slotDurationMin,
          }
        : undefined,
      blockedDates: p.blockedDates.map((b) => ({
        date: b.date.toISOString().slice(0, 10),
        reason: b.reason,
      })),
    };
  }
}
