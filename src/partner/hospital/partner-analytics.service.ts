import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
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
import {
  Transaction,
  TransactionDocument,
  TransactionStatus,
} from '../../core/payments/schemas/transaction.schema';
import { User, UserDocument } from '../../core/users/schemas/user.schema';
import { PartnerActor } from '../rbac/partner-perm.guard';
import { OrgType, StaffRole, roleLabel } from '../rbac/partner-permissions';
import {
  MemberStatus,
  PartnerMember,
  PartnerMemberDocument,
} from '../staff/schemas/partner-member.schema';
import {
  ConsultationNote,
  ConsultationNoteDocument,
} from '../clinical/schemas/consultation-note.schema';
import {
  Prescription,
  PrescriptionDocument,
} from '../clinical/schemas/prescription.schema';
import {
  Referral,
  ReferralDocument,
  ReferralStatus,
} from '../referrals/schemas/referral.schema';
import {
  LabOrderDocument,
  LabOrderStatus,
  PartnerLabOrder,
} from '../lab/schemas/lab-order.schema';
import {
  AdmissionDocument,
  PartnerAdmission,
} from './schemas/admission.schema';
import { PartnerClaimsService } from './partner-claims.service';
import {
  BillPaymentRow,
  PartnerBillPaymentsService,
} from './partner-bill-payments.service';
import { CREDIT_METHODS } from './schemas/bill-payment.schema';
import {
  FORECAST_WEEKS,
  VISITS_PER_CLINICIAN_HOUR,
  WEEKDAY_NAMES,
  dayCode,
  expectedDemand,
  pickForShift,
  rosteredCount,
  suggestShifts,
} from './staffing-forecast';
import { wallClock } from './clock';
import { AppNotificationsService } from '../../notifications/app-notifications.service';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AuditAction } from '../../audit-log/schemas/audit-log.schema';
import {
  SystemSettings,
  SystemSettingsDocument,
} from '../../admin/settings/schemas/system-settings.schema';

/** wallClock's weekday codes in forecast order (Monday first). */
const WALL_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const DAY = 86_400_000;
const round2 = (v: number) => Math.round(v * 100) / 100;
/** Who sees the patients: a clinic's admin is its practising doctor. */
const CLINICIANS: Record<OrgType, StaffRole[]> = {
  [OrgType.CLINIC]: [StaffRole.DOCTOR, StaffRole.ADMIN],
  [OrgType.HOSPITAL]: [StaffRole.DOCTOR],
  [OrgType.DIAGNOSTIC]: [StaffRole.DOCTOR, StaffRole.TECHNICIAN],
};
const UPCOMING_DAYS = 7;
const BOOKED = [
  AppointmentStatus.CONFIRMED,
  AppointmentStatus.REQUESTED,
  AppointmentStatus.COMPLETED,
  AppointmentStatus.NO_SHOW,
];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Department Utilization Analytics and the Billing & Claims dashboard. */
@Injectable()
export class PartnerAnalyticsService {
  constructor(
    @InjectModel(Appointment.name)
    private readonly appointmentModel: Model<AppointmentDocument>,
    @InjectModel(AppointmentSlot.name)
    private readonly slotModel: Model<AppointmentSlotDocument>,
    @InjectModel(Transaction.name)
    private readonly txModel: Model<TransactionDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(PartnerMember.name)
    private readonly memberModel: Model<PartnerMemberDocument>,
    @InjectModel(ConsultationNote.name)
    private readonly noteModel: Model<ConsultationNoteDocument>,
    @InjectModel(Prescription.name)
    private readonly rxModel: Model<PrescriptionDocument>,
    @InjectModel(Referral.name)
    private readonly referralModel: Model<ReferralDocument>,
    @InjectModel(PartnerLabOrder.name)
    private readonly labOrderModel: Model<LabOrderDocument>,
    @InjectModel(PartnerAdmission.name)
    private readonly admissionModel: Model<AdmissionDocument>,
    @InjectModel(SystemSettings.name)
    private readonly settingsModel: Model<SystemSettingsDocument>,
    private readonly claims: PartnerClaimsService,
    private readonly billPayments: PartnerBillPaymentsService,
    private readonly config: ConfigService,
    private readonly notifications: AppNotificationsService,
    private readonly audit: AuditLogService,
  ) {}

  /** Suggested extra shifts, from the last eight weeks of bookings and the roster. */
  async staffingForecast(actor: PartnerActor) {
    const providerId = actor.provider._id;
    const now = startOfDay(new Date());
    const since = new Date(now.getTime() - FORECAST_WEEKS * 7 * DAY);
    const slots = await this.slotModel
      .find({ providerId, date: { $gte: since, $lt: now } })
      .exec();
    const slotById = new Map(slots.map((s) => [s.id, s]));
    const [appointments, members] = await Promise.all([
      this.appointmentModel
        .find({
          providerId,
          slotId: { $in: slots.map((s) => s._id) },
          status: { $in: BOOKED },
        })
        .select('slotId')
        .lean()
        .exec(),
      this.memberModel
        .find({
          providerId,
          status: MemberStatus.ACTIVE,
          role: { $in: CLINICIANS[actor.orgType] },
        })
        .select('dutySchedule')
        .lean()
        .exec(),
    ]);
    const visits = appointments.flatMap((a) => {
      const s = slotById.get(a.slotId.toString());
      const hour = Number.parseInt(s?.time?.slice(0, 2) ?? '', 10);
      if (!s || !Number.isFinite(hour) || hour < 0 || hour > 23) return [];
      return [
        {
          weekday: (s.date.getUTCDay() + 6) % 7,
          hour,
          weeksAgo: Math.floor((now.getTime() - s.date.getTime()) / (7 * DAY)),
        },
      ];
    });
    // A diagnostic centre's load is its lab orders as much as its bookings.
    if (actor.orgType === OrgType.DIAGNOSTIC) {
      const orders = await this.labOrderModel
        .find({
          providerId,
          createdAt: { $gte: since, $lt: now },
          status: { $ne: LabOrderStatus.CANCELLED },
        })
        .select('createdAt')
        .lean()
        .exec();
      for (const o of orders) {
        const at = (o as { createdAt?: Date }).createdAt;
        if (!at) continue;
        const wc = wallClock(at);
        visits.push({
          weekday: WALL_DAYS.indexOf(wc.weekday),
          hour: Math.floor(wc.minutes / 60),
          weeksAgo: Math.floor((now.getTime() - at.getTime()) / (7 * DAY)),
        });
      }
    }
    const demand = expectedDemand(visits);
    const rostered = rosteredCount(members);
    return {
      weeks: FORECAST_WEEKS,
      visitsPerClinicianHour: VISITS_PER_CLINICIAN_HOUR,
      visitsConsidered: visits.length,
      suggestions: suggestShifts(demand, rostered),
      // Per weekday (Monday first) and hour, for the Busy hours hover.
      demand: demand.map((row) => row.map((v) => round2(v))),
      rostered,
    };
  }

  /**
   * One click from a busy window: adds that many people (technicians in a lab,
   * doctors elsewhere) to the duty roster for it — those not already on at the
   * time, lightest weekly load first — and tells each of them.
   */
  async allocate(
    actor: PartnerActor,
    dto: { weekday: number; start: string; end: string; count: number },
  ) {
    if (dto.start >= dto.end)
      throw new BadRequestException('The shift must end after it starts');
    const roles =
      actor.orgType === OrgType.DIAGNOSTIC
        ? [StaffRole.TECHNICIAN]
        : CLINICIANS[actor.orgType];
    const staff = await this.memberModel
      .find({
        providerId: actor.provider._id,
        status: MemberStatus.ACTIVE,
        role: { $in: roles },
      })
      .exec();
    const picked = pickForShift(
      staff,
      dto.weekday,
      dto.start,
      dto.end,
      dto.count,
    );
    const day = dayCode(dto.weekday);
    const label = `${WEEKDAY_NAMES[dto.weekday]} ${dto.start}–${dto.end}`;
    for (const m of picked) {
      m.dutySchedule.push({ day, start: dto.start, end: dto.end } as never);
      m.markModified('dutySchedule');
      await m.save();
      if (m.userId.toString() !== actor.userId)
        await this.notifications
          .create(m.userId.toString(), {
            trigger: 'partner_roster_change',
            category: 'general',
            title: 'Added to the roster',
            message: `${actor.member.fullName} added you to the duty roster for ${label} (expected busy hours).`,
            lockScreenText: 'Roster update',
            actionLabel: 'Open',
            actionRoute: '/partner/staff',
          })
          .catch(() => undefined);
    }
    await this.audit.record({
      actorId: actor.userId,
      action: AuditAction.PARTNER_STAFF_DUTY,
      targetType: 'Provider',
      targetId: actor.provider.id,
      metadata: {
        providerId: actor.provider.id,
        label: `Roster: ${picked.length} added for ${label}${picked.length ? ` (${picked.map((m) => m.fullName).join(', ')})` : ''}`,
        requested: dto.count,
      },
      ipAddress: actor.ip,
    });
    return {
      allocated: picked.map((m) => ({ id: m.id, name: m.fullName })),
      shortBy: dto.count - picked.length,
      window: label,
    };
  }

  async analytics(actor: PartnerActor, days = 30) {
    const providerId = actor.provider._id;
    const now = new Date();
    const since = startOfDay(new Date(now.getTime() - (days - 1) * DAY));
    const endOfToday = new Date(startOfDay(now).getTime() + DAY);
    // Load views (busy hours, departments, workload) also count visits already
    // booked for the coming week; revenue and utilisation stay historical.
    const until = new Date(endOfToday.getTime() + UPCOMING_DAYS * DAY);

    const slots = await this.slotModel
      .find({ providerId, date: { $gte: since, $lt: until } })
      .exec();
    const slotById = new Map(slots.map((s) => [s.id, s]));
    const appointments = await this.appointmentModel
      .find({
        providerId,
        slotId: { $in: slots.map((s) => s._id) },
        status: { $in: BOOKED },
      })
      .exec();
    const members = await this.memberModel.find({ providerId }).exec();
    const memberById = new Map(members.map((m) => [m.id, m]));
    const departmentOf = (a: AppointmentDocument) =>
      a.department ||
      (a.assignedMemberId &&
        memberById.get(a.assignedMemberId.toString())?.department) ||
      'Unassigned';

    // Busy hours: weekday × hour heatmap of booked visits.
    const heat = WEEKDAYS.map(() => Array.from({ length: 24 }, () => 0));
    for (const a of appointments) {
      const s = slotById.get(a.slotId.toString());
      if (!s) continue;
      const weekday = (s.date.getUTCDay() + 6) % 7;
      const hour = Number.parseInt(s.time?.slice(0, 2) ?? '', 10);
      if (Number.isFinite(hour) && hour >= 0 && hour < 24)
        heat[weekday][hour] += 1;
    }

    // Revenue by department, via the appointment each payment was for.
    const txs = await this.txModel
      .find({
        providerId,
        status: TransactionStatus.SUCCESSFUL,
        paidAt: { $gte: since, $lt: endOfToday },
      })
      .exec();
    const apptIds = txs
      .map((t) => t.appointmentId)
      .filter((id): id is Types.ObjectId => !!id);
    const paidAppts = await this.appointmentModel
      .find({ _id: { $in: apptIds } })
      .exec();
    const apptById = new Map(paidAppts.map((a) => [a.id, a]));

    const depts = new Map<
      string,
      {
        department: string;
        appointments: number;
        completed: number;
        revenue: number;
      }
    >();
    const dept = (name: string) => {
      if (!depts.has(name))
        depts.set(name, {
          department: name,
          appointments: 0,
          completed: 0,
          revenue: 0,
        });
      return depts.get(name)!;
    };
    for (const d of actor.provider.departments ?? []) dept(d);
    for (const a of appointments) {
      const d = dept(departmentOf(a));
      d.appointments += 1;
      if (a.status === AppointmentStatus.COMPLETED) d.completed += 1;
    }
    for (const t of txs) {
      const a = t.appointmentId
        ? apptById.get(t.appointmentId.toString())
        : undefined;
      dept(a ? departmentOf(a) : 'Other').revenue += t.amount;
    }

    // Staff workload over the window.
    const [notes, rxs, admissions] = await Promise.all([
      this.noteModel.aggregate<{ _id: Types.ObjectId; n: number }>([
        { $match: { providerId, status: 'signed', signedAt: { $gte: since } } },
        { $group: { _id: '$authorMemberId', n: { $sum: 1 } } },
      ]),
      this.rxModel.aggregate<{ _id: Types.ObjectId; n: number }>([
        {
          $match: {
            providerId,
            status: { $in: ['signed', 'cancelled'] },
            signedAt: { $gte: since },
          },
        },
        { $group: { _id: '$authorMemberId', n: { $sum: 1 } } },
      ]),
      actor.orgType === OrgType.HOSPITAL
        ? this.admissionModel.aggregate<{ _id: Types.ObjectId; n: number }>([
            {
              $match: {
                providerId,
                admittedAt: { $gte: since },
                attendingMemberId: { $exists: true },
              },
            },
            { $group: { _id: '$attendingMemberId', n: { $sum: 1 } } },
          ])
        : Promise.resolve([] as { _id: Types.ObjectId; n: number }[]),
    ]);
    const count = (rows: { _id: Types.ObjectId; n: number }[]) =>
      new Map(rows.map((r) => [r._id?.toString(), r.n]));
    const notesBy = count(notes);
    const rxBy = count(rxs);
    const admBy = count(admissions);
    const workload = members
      .filter((m) => m.status === MemberStatus.ACTIVE)
      .map((m) => {
        const assigned = appointments.filter(
          (a) => a.assignedMemberId?.toString() === m.id,
        );
        return {
          memberId: m.id,
          name: m.fullName,
          role: roleLabel(actor.orgType, m.role),
          department: m.department ?? null,
          appointments: assigned.length,
          completed: assigned.filter(
            (a) => a.status === AppointmentStatus.COMPLETED,
          ).length,
          notesSigned: notesBy.get(m.id) ?? 0,
          prescriptionsSigned: rxBy.get(m.id) ?? 0,
          admissions: admBy.get(m.id) ?? 0,
          dutyHoursPerWeek:
            Math.round(
              m.dutySchedule.reduce(
                (h, b) => h + minutes(b.end) / 60 - minutes(b.start) / 60,
                0,
              ) * 10,
            ) / 10,
        };
      })
      .filter(
        (w) =>
          w.appointments ||
          w.notesSigned ||
          w.prescriptionsSigned ||
          w.admissions ||
          w.dutyHoursPerWeek,
      )
      .sort(
        (a, b) =>
          b.appointments - a.appointments || b.notesSigned - a.notesSigned,
      );

    // Daily trend + slot utilisation (past days only).
    const trend = Array.from({ length: days }, (_, i) => {
      const d = new Date(since.getTime() + i * DAY);
      return {
        date: d.toISOString().slice(0, 10),
        appointments: 0,
        completed: 0,
        revenue: 0,
      };
    });
    const trendByDate = new Map(trend.map((t) => [t.date, t]));
    for (const a of appointments) {
      const s = slotById.get(a.slotId.toString());
      const t = s && trendByDate.get(s.date.toISOString().slice(0, 10));
      if (!t) continue;
      t.appointments += 1;
      if (a.status === AppointmentStatus.COMPLETED) t.completed += 1;
    }
    for (const tx of txs) {
      const t =
        tx.paidAt && trendByDate.get(tx.paidAt.toISOString().slice(0, 10));
      if (t) t.revenue += tx.amount;
    }
    const pastSlots = slots.filter(
      (s) =>
        s.date < startOfDay(now) &&
        s.status !== AppointmentSlotStatus.BLOCKED &&
        s.status !== AppointmentSlotStatus.DESK,
    );
    const bookedPast = pastSlots.filter(
      (s) => s.status === AppointmentSlotStatus.BOOKED,
    ).length;

    const referrals = await this.referralModel
      .find({
        $or: [{ fromProviderId: providerId }, { toProviderId: providerId }],
        createdAt: { $gte: since },
      })
      .select('fromProviderId status')
      .lean()
      .exec();
    const refCounts = (out: boolean) => {
      const rows = referrals.filter(
        (r) => r.fromProviderId.equals(providerId) === out,
      );
      return {
        total: rows.length,
        accepted: rows.filter(
          (r) =>
            r.status === ReferralStatus.ACCEPTED ||
            r.status === ReferralStatus.COMPLETED,
        ).length,
        declined: rows.filter((r) => r.status === ReferralStatus.DECLINED)
          .length,
        pending: rows.filter((r) => r.status === ReferralStatus.SENT).length,
      };
    };

    let lab: unknown = null;
    if (actor.orgType === OrgType.DIAGNOSTIC) {
      const orders = await this.labOrderModel
        .find({ providerId, createdAt: { $gte: since } })
        .exec();
      const byCategory = new Map<
        string,
        { category: string; tests: number; revenue: number }
      >();
      for (const o of orders.filter(
        (x) => x.status !== LabOrderStatus.CANCELLED,
      )) {
        for (const i of o.items) {
          const e = byCategory.get(i.category) ?? {
            category: i.category,
            tests: 0,
            revenue: 0,
          };
          e.tests += 1;
          if (o.payment?.status === 'paid') e.revenue += i.price;
          byCategory.set(i.category, e);
        }
      }
      lab = {
        orders: orders.length,
        byCategory: [...byCategory.values()].sort((a, b) => b.tests - a.tests),
      };
    }

    const upcoming = appointments.filter((a) => {
      const s = slotById.get(a.slotId.toString());
      return !!s && s.date >= endOfToday;
    }).length;

    return {
      windowDays: days,
      upcomingDays: UPCOMING_DAYS,
      totals: {
        appointments: appointments.length - upcoming,
        upcoming,
        completed: appointments.filter(
          (a) => a.status === AppointmentStatus.COMPLETED,
        ).length,
        noShows: appointments.filter(
          (a) => a.status === AppointmentStatus.NO_SHOW,
        ).length,
        revenue: txs.reduce((s, t) => s + t.amount, 0),
        slotUtilisation: pastSlots.length
          ? Math.round((bookedPast / pastSlots.length) * 100)
          : null,
      },
      busyHours: { weekdays: WEEKDAYS, matrix: heat },
      departments: [...depts.values()].sort(
        (a, b) => b.appointments - a.appointments || b.revenue - a.revenue,
      ),
      workload,
      trend,
      referrals: { outgoing: refCounts(true), incoming: refCounts(false) },
      lab,
    };
  }

  async billing(actor: PartnerActor, days = 30) {
    const providerId = actor.provider._id;
    const now = new Date();
    const today = startOfDay(now);
    const weekStart = new Date(
      today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY,
    );
    const monthStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    const since = startOfDay(new Date(now.getTime() - (days - 1) * DAY));

    const [paid, all, settlement, recent] = await Promise.all([
      this.txModel
        .find({
          providerId,
          status: {
            $in: [
              TransactionStatus.SUCCESSFUL,
              TransactionStatus.PARTIALLY_REFUNDED,
            ],
          },
          paidAt: { $gte: since < monthStart ? since : monthStart },
        })
        .exec()
        // Every total and share below is of what was kept.
        .then((rows) => {
          for (const t of rows) t.amount -= t.refundAmount ?? 0;
          return rows;
        }),
      this.txModel.aggregate<{
        _id: string;
        total: number;
        refunded: number;
        n: number;
      }>([
        { $match: { providerId, createdAt: { $gte: since } } },
        {
          $group: {
            _id: '$status',
            total: { $sum: '$amount' },
            refunded: { $sum: { $ifNull: ['$refundAmount', 0] } },
            n: { $sum: 1 },
          },
        },
      ]),
      this.txModel.aggregate<{ _id: string; total: number }>([
        {
          $match: {
            providerId,
            status: {
              $in: [
                TransactionStatus.SUCCESSFUL,
                TransactionStatus.PARTIALLY_REFUNDED,
              ],
            },
          },
        },
        {
          $group: {
            _id: '$settlementStatus',
            total: {
              $sum: {
                $subtract: ['$amount', { $ifNull: ['$refundAmount', 0] }],
              },
            },
          },
        },
      ]),
      this.txModel
        .find({ providerId })
        .sort({ createdAt: -1 })
        .limit(15)
        .exec(),
    ]);
    // Bills taken at the organisation's own desk, often split across methods.
    const hospital = actor.orgType === OrgType.HOSPITAL;
    const [desk, deskRecent]: BillPaymentRow[][] = await Promise.all([
      this.billPayments.since(
        providerId,
        since < monthStart ? since : monthStart,
      ),
      this.billPayments.latest(providerId, 15),
    ]);
    const kept = (p: BillPaymentRow) => p.total - (p.refunded ?? 0);
    const sumSince = (d: Date) =>
      round2(
        paid
          .filter((t) => t.paidAt && t.paidAt >= d)
          .reduce((s, t) => s + t.amount, 0) +
          desk
            .filter((p) => p.receivedAt >= d)
            .reduce((s, p) => s + kept(p), 0),
      );
    // Each share of a split bill counts under its own method, so the ledger adds up per method.
    const byMethod = new Map<
      string,
      { method: string; channel: 'online' | 'desk'; amount: number }
    >();
    const addMethod = (
      method: string,
      channel: 'online' | 'desk',
      amount: number,
    ) => {
      const row = byMethod.get(`${channel}:${method}`) ?? {
        method,
        channel,
        amount: 0,
      };
      row.amount += amount;
      byMethod.set(`${channel}:${method}`, row);
    };
    for (const t of paid.filter((x) => x.paidAt && x.paidAt >= since))
      addMethod(t.paymentMethod || 'unspecified', 'online', t.amount);
    const deskInWindow = desk.filter((p) => p.receivedAt >= since);
    for (const p of deskInWindow)
      for (const part of p.parts) addMethod(part.method, 'desk', part.amount);
    for (const p of deskInWindow)
      for (const back of p.refunds ?? [])
        addMethod(back.method, 'desk', -back.amount);
    const daily = Array.from({ length: days }, (_, i) => ({
      date: new Date(since.getTime() + i * DAY).toISOString().slice(0, 10),
      amount: 0,
    }));
    const dailyBy = new Map(daily.map((d) => [d.date, d]));
    for (const t of paid) {
      const d = t.paidAt && dailyBy.get(t.paidAt.toISOString().slice(0, 10));
      if (d) d.amount += t.amount;
    }
    for (const p of desk) {
      const d = dailyBy.get(p.receivedAt.toISOString().slice(0, 10));
      if (d) d.amount = round2(d.amount + kept(p));
    }
    const status = (s: TransactionStatus) =>
      all.find((a) => a._id === String(s));
    const patients = await this.userModel
      .find({ _id: { $in: recent.map((t) => t.patientId) } })
      .select('fullName')
      .lean()
      .exec();
    const nameById = new Map(
      patients.map((p) => [p._id.toString(), p.fullName]),
    );

    let lab: unknown = null;
    if (actor.orgType === OrgType.DIAGNOSTIC) {
      const orders = await this.labOrderModel
        .find({ providerId, createdAt: { $gte: since } })
        .select('total payment status')
        .lean()
        .exec();
      const live = orders.filter((o) => o.status !== LabOrderStatus.CANCELLED);
      lab = {
        billed: live.reduce((s, o) => s + (o.total ?? 0), 0),
        collected: live
          .filter((o) => o.payment?.status === 'paid')
          .reduce((s, o) => s + (o.total ?? 0), 0),
        outstanding: live
          .filter((o) => (o.payment?.status ?? 'unpaid') === 'unpaid')
          .reduce((s, o) => s + (o.total ?? 0), 0),
        unpaidOrders: live.filter(
          (o) => (o.payment?.status ?? 'unpaid') === 'unpaid',
        ).length,
      };
    }

    return {
      windowDays: days,
      consultationFee: actor.provider.consultationFee ?? null,
      revenue: {
        today: sumSince(today),
        week: sumSince(weekStart),
        month: sumSince(monthStart),
        window: sumSince(since),
      },
      pending: status(TransactionStatus.PENDING)?.total ?? 0,
      refunded: round2(
        (status(TransactionStatus.REFUNDED)?.total ?? 0) +
          (status(TransactionStatus.PARTIALLY_REFUNDED)?.refunded ?? 0) +
          deskInWindow.reduce((s, p) => s + (p.refunded ?? 0), 0),
      ),
      failed: status(TransactionStatus.FAILED)?.n ?? 0,
      payouts: {
        settled: settlement.find((s) => s._id === 'settled')?.total ?? 0,
        awaiting: settlement
          .filter((s) => s._id !== 'settled')
          .reduce((a, s) => a + s.total, 0),
      },
      byMethod: [...byMethod.values()]
        .map((m) => ({ ...m, amount: round2(m.amount) }))
        .sort((a, b) => b.amount - a.amount),
      daily,
      recent: [
        ...recent.map((t) => {
          const meta = (t.metadata ?? {}) as Record<string, string>;
          const refunded = t.refundAmount ?? 0;
          return {
            id: t.id,
            source: 'online' as const,
            receiptNo: `AYV-${t.id.slice(-8).toUpperCase()}`,
            invoiceNo: null,
            patientName: nameById.get(t.patientId.toString()) ?? 'Patient',
            description: null,
            amount: t.amount,
            currency: t.currency,
            method: t.paymentMethod ?? null,
            methods: t.paymentMethod
              ? [
                  {
                    method: t.paymentMethod,
                    amount: t.amount,
                    reference: null,
                    claimNo: null,
                  },
                ]
              : [],
            split: false,
            status: t.status,
            settlementStatus: t.settlementStatus,
            paidAt: t.paidAt?.toISOString() ?? null,
            createdAt: (t.createdAt ?? new Date()).toISOString(),
            recordedByName: null,
            voidReason: null,
            refunded,
            refunds: refunded
              ? [
                  {
                    refundNo: meta.refundNo ?? `RFD-${t.id.slice(-6).toUpperCase()}`,
                    amount: refunded,
                    method:
                      meta.refundDestination === 'wallet'
                        ? 'ayuva_care_pay'
                        : t.paymentMethod ?? 'online',
                    reason: t.refundReason ?? 'Refunded',
                    at: (t.refundedAt ?? new Date()).toISOString(),
                    byName: meta.refundedBy ?? null,
                  },
                ]
              : [],
          };
        }),
        ...deskRecent.map((p) => this.billPayments.row(p)),
      ]
        .sort((a, b) =>
          (b.paidAt ?? b.createdAt).localeCompare(a.paidAt ?? a.createdAt),
        )
        .slice(0, 20),
      // Billing-desk receipts in the window; credit shares are still owed by an insurer or employer.
      desk: hospital
        ? {
            receipts: deskInWindow.length,
            total: round2(deskInWindow.reduce((s, p) => s + kept(p), 0)),
            onCredit: round2(
              deskInWindow
                .flatMap((p) => p.parts)
                .filter((x) => CREDIT_METHODS.includes(x.method))
                .reduce((s, x) => s + x.amount, 0),
            ),
          }
        : null,
      lab,
      inHouseDoctorsEnabled: !!actor.provider.inHouseDoctorsEnabled,
      claims: hospital ? await this.claims.summary(providerId) : null,
      split: await this.earningsSplit(
        actor,
        paid.filter((t) => t.paidAt && t.paidAt >= since),
      ),
    };
  }

  /** Net monthly earnings for a logged-in doctor (or solo clinic owner) after platform fee. */
  async myEarningsThisMonth(actor: PartnerActor): Promise<number | null> {
    if (actor.orgType !== OrgType.CLINIC && actor.role !== StaffRole.DOCTOR) {
      return null;
    }
    const now = new Date();
    const monthStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    const txs = await this.txModel
      .find({
        providerId: actor.provider._id,
        status: {
          $in: [
            TransactionStatus.SUCCESSFUL,
            TransactionStatus.PARTIALLY_REFUNDED,
          ],
        },
        paidAt: { $gte: monthStart },
      })
      .exec()
      .then((rows) => {
        for (const t of rows) t.amount -= t.refundAmount ?? 0;
        return rows;
      });
    const split = await this.earningsSplit(actor, txs);
    const money = (v: number) => Math.round(v * 100) / 100;
    if (actor.orgType === OrgType.CLINIC && actor.role === StaffRole.ADMIN) {
      const desk = await this.billPayments.since(actor.provider._id, monthStart);
      const deskKept = desk.reduce(
        (sum, p) => sum + (p.total - (p.refunded ?? 0)),
        0,
      );
      return money(split.net + deskKept);
    }
    const mine = split.doctors.find(
      (d) => d.memberId === actor.member._id.toString(),
    );
    if (!mine) return 0;
    if (mine.sharePercent === null && actor.orgType === OrgType.CLINIC) {
      return mine.net;
    }
    return mine.doctorEarnings;
  }

  /**
   * Who earned what in the window: Ayuva's platform fee comes off the top, then
   * each doctor's configured share of the rest is separated from what the
   * organisation keeps. A payment counts for the doctor assigned to its booking.
   */
  private async earningsSplit(actor: PartnerActor, txs: TransactionDocument[]) {
    const sysSettings = await this.settingsModel
      .findOne()
      .select('defaultPlatformFeePercent')
      .lean()
      .exec();
    const percent =
      actor.provider.platformFeePercent ??
      sysSettings?.defaultPlatformFeePercent ??
      this.config.get<number>('payments.platformFeePercent') ??
      15;
    const money = (v: number) => Math.round(v * 100) / 100;
    const apptIds = txs
      .map((t) => t.appointmentId)
      .filter((id): id is Types.ObjectId => !!id);
    const [appts, members] = await Promise.all([
      this.appointmentModel
        .find({ _id: { $in: apptIds } })
        .select('assignedMemberId')
        .lean()
        .exec(),
      this.memberModel
        .find({ providerId: actor.provider._id })
        .select('fullName role revenueSharePercent')
        .lean()
        .exec(),
    ]);
    const doctorOf = new Map(
      appts.map((a) => [a._id.toString(), a.assignedMemberId?.toString()]),
    );
    const memberById = new Map(members.map((m) => [m._id.toString(), m]));

    const byDoctor = new Map<
      string,
      { consultations: number; gross: number }
    >();
    for (const t of txs) {
      const key =
        (t.appointmentId && doctorOf.get(t.appointmentId.toString())) ||
        'unassigned';
      const row = byDoctor.get(key) ?? { consultations: 0, gross: 0 };
      row.consultations += 1;
      row.gross += t.amount;
      byDoctor.set(key, row);
    }

    const doctors = [...byDoctor.entries()].map(([key, row]) => {
      const member = key === 'unassigned' ? undefined : memberById.get(key);
      const platformFee = money((row.gross * percent) / 100);
      const net = money(row.gross - platformFee);
      const sharePercent = member?.revenueSharePercent ?? null;
      const doctorEarnings =
        sharePercent === null ? 0 : money((net * sharePercent) / 100);
      return {
        memberId: member ? key : null,
        name: member?.fullName ?? 'No doctor assigned',
        role: member ? roleLabel(actor.orgType, member.role) : null,
        consultations: row.consultations,
        gross: money(row.gross),
        platformFee,
        net,
        sharePercent,
        doctorEarnings,
        organisationShare: money(net - doctorEarnings),
      };
    });
    doctors.sort(
      (a, b) =>
        Number(a.memberId === null) - Number(b.memberId === null) ||
        b.gross - a.gross,
    );
    const total = (
      k:
        | 'gross'
        | 'platformFee'
        | 'net'
        | 'doctorEarnings'
        | 'organisationShare',
    ) => money(doctors.reduce((s, d) => s + d[k], 0));
    return {
      platformFeePercent: percent,
      gross: total('gross'),
      platformFee: total('platformFee'),
      net: total('net'),
      doctorEarnings: total('doctorEarnings'),
      organisationShare: total('organisationShare'),
      doctors,
    };
  }
}

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setUTCHours(0, 0, 0, 0);
  return x;
}

function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}
