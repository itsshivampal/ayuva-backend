import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomBytes } from 'node:crypto';
import {
  Appointment,
  AppointmentDocument,
} from '../../core/appointments/schemas/appointment.schema';
import {
  Provider,
  ProviderDocument,
} from '../../core/providers/schemas/provider.schema';
import { AppNotificationsService } from '../../notifications/app-notifications.service';
import { StorageService } from '../../storage/storage.service';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { recentPast } from '../../common/utils/recent-past';
import { LiveBus } from '../../common/live/live-bus.service';
import {
  AuditAction,
  AuditLog,
  AuditLogDocument,
} from '../../audit-log/schemas/audit-log.schema';
import { classifyImaging } from './imaging-files';
import { buildSafeRegex } from '../../common/utils/regex.util';
import { PartnerActor } from '../rbac/partner-perm.guard';
import { Perm } from '../rbac/partner-permissions';
import { PartnerNotifierService } from '../notify/partner-notifier.service';
import { PartnerTrigger } from '../notify/partner-triggers';
import {
  MemberStatus,
  PartnerMember,
  PartnerMemberDocument,
} from '../staff/schemas/partner-member.schema';
import { PartnerPatientsService } from '../clinical/partner-patients.service';
import {
  ReferralDocument,
  ReferralPriority,
} from '../referrals/schemas/referral.schema';
import {
  ImagingFile,
  LabCollection,
  LabOrderDocument,
  LabOrderStatus,
  LabSample,
  PartnerLabOrder,
} from './schemas/lab-order.schema';
import {
  STAGE_LABEL,
  SampleStage,
  labelCode,
  labelTypes,
} from './sample-tracking';
import { LabResult, LabResultDocument } from './schemas/lab-result.schema';
import { LabCatalogItemDocument } from './schemas/lab-catalog-item.schema';
import { PartnerLabCatalogService } from './partner-lab-catalog.service';

export function computeLabOrderTotals(
  subtotal: number,
  discountType?: 'amount' | 'percent',
  discountValue = 0,
  gstPct = 0,
) {
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const sub = round2(Math.max(0, subtotal));
  const rawDisc = Math.max(0, discountValue || 0);
  const disc =
    discountType === 'percent'
      ? round2((sub * Math.min(100, rawDisc)) / 100)
      : round2(Math.min(sub, rawDisc));
  const taxable = Math.max(0, round2(sub - disc));
  const gstRate = Math.min(40, Math.max(0, gstPct || 0));
  const gstAmount = round2((taxable * gstRate) / 100);
  const total = round2(taxable + gstAmount);
  return {
    subtotal: sub,
    discountType: discountType ?? (rawDisc > 0 ? 'amount' : undefined),
    discountValue: rawDisc,
    discountAmount: disc,
    gstPct: gstRate,
    gstAmount,
    total,
  };
}
import { PartnerLabInventoryService } from './partner-lab-inventory.service';
import { PartnerColdChainService } from './partner-cold-chain.service';
import {
  AdvanceLabOrderDto,
  CreateLabOrderDto,
  CriticalCalloutDto,
  LabOrdersQueryDto,
  PrintLabelsDto,
  SampleBoardQueryDto,
  ScanSampleDto,
  TrackScanDto,
  UpdateLabOrderDto,
} from './dto/lab.dto';

/** Pipeline order; an order only ever moves forward. DELIVERED is reached by releasing a report. */
const FLOW = [
  LabOrderStatus.ORDERED,
  LabOrderStatus.SAMPLE_COLLECTED,
  LabOrderStatus.PROCESSING,
  LabOrderStatus.REPORT_READY,
  LabOrderStatus.DELIVERED,
];
const OPEN = [
  LabOrderStatus.ORDERED,
  LabOrderStatus.SAMPLE_COLLECTED,
  LabOrderStatus.PROCESSING,
  LabOrderStatus.REPORT_READY,
];
const DICOM_MAX_BYTES = 60 * 1024 * 1024;
/** One imaging-view audit entry per person per study within this window. */
const IMAGING_VIEW_WINDOW_MS = 30 * 60 * 1000;

/** An imaging attachment as the portal sees it (series identifiers included). */
function imagingItem(f: ImagingFile & { _id: Types.ObjectId }) {
  return {
    id: f._id.toString(),
    fileName: f.fileName,
    size: f.size,
    uploadedAt: f.uploadedAt.toISOString(),
    uploadedByName: f.uploadedByName ?? null,
    description: f.description ?? null,
    kind: f.kind ?? 'dicom',
    modality: f.modality ?? null,
    studyUid: f.studyUid ?? null,
    seriesUid: f.seriesUid ?? null,
    seriesNumber: f.seriesNumber ?? null,
    seriesDescription: f.seriesDescription ?? null,
    instanceNumber: f.instanceNumber ?? null,
  };
}
function sampleView(s: LabSample) {
  return {
    barcode: s.barcode,
    linkedAt: s.linkedAt.toISOString(),
    linkedByName: s.linkedByName ?? null,
    verifiedAt: s.verifiedAt?.toISOString() ?? null,
    verifiedByName: s.verifiedByName ?? null,
    stage: s.stage ?? 'collected',
    sampleType: s.sampleType ?? null,
    events: (s.events ?? []).map((e) => ({
      at: e.at.toISOString(),
      stage: e.stage,
      byName: e.byName ?? null,
      note: e.note ?? null,
    })),
  };
}
const MAX_SAMPLES = 10;
const CALLOUT_METHOD: Record<string, string> = {
  phone: 'by phone',
  in_person: 'in person',
  message: 'by message',
  other: '',
};

/** Order Pipeline (Lab Queue) and Technician Assignment. */
@Injectable()
export class PartnerLabOrdersService {
  constructor(
    @InjectModel(PartnerLabOrder.name)
    private readonly orderModel: Model<LabOrderDocument>,
    @InjectModel(LabResult.name)
    private readonly resultModel: Model<LabResultDocument>,
    @InjectModel(PartnerMember.name)
    private readonly memberModel: Model<PartnerMemberDocument>,
    @InjectModel(Appointment.name)
    private readonly appointmentModel: Model<AppointmentDocument>,
    @InjectModel(Provider.name)
    private readonly providerModel: Model<ProviderDocument>,
    private readonly catalog: PartnerLabCatalogService,
    private readonly inventory: PartnerLabInventoryService,
    private readonly patients: PartnerPatientsService,
    private readonly notifier: PartnerNotifierService,
    private readonly notifications: AppNotificationsService,
    private readonly storage: StorageService,
    private readonly audit: AuditLogService,
    private readonly coldChain: PartnerColdChainService,
    @InjectModel(AuditLog.name)
    private readonly auditModel: Model<AuditLogDocument>,
    private readonly live: LiveBus,
  ) {}

  async list(actor: PartnerActor, q: LabOrdersQueryDto) {
    const filter: Record<string, unknown> = { providerId: actor.provider._id };
    if (q.status === 'open') filter.status = { $in: OPEN };
    else if (q.status) filter.status = q.status;
    if (q.payment === 'unpaid') {
      filter['payment.status'] = 'unpaid';
      filter.total = { $gt: 0 };
      if (!q.status) filter.status = { $ne: LabOrderStatus.CANCELLED };
    }
    if (q.patientId) filter.patientId = new Types.ObjectId(q.patientId);
    if (q.assigned === 'me') {
      filter.$or = [
        { technicianMemberId: actor.member._id },
        { collectorMemberId: actor.member._id },
      ];
    } else if (q.assigned === 'none') {
      filter.technicianMemberId = { $exists: false };
    } else if (q.assigned && Types.ObjectId.isValid(q.assigned)) {
      const mid = new Types.ObjectId(q.assigned);
      filter.$or = [{ technicianMemberId: mid }, { collectorMemberId: mid }];
    }
    if (q.q?.trim()) {
      const re = buildSafeRegex(q.q);
      // A scanned vial barcode finds its order too.
      const or = [
        { orderNo: re },
        { patientName: re },
        { 'items.name': re },
        { 'samples.barcode': re },
      ];
      filter.$and = [...((filter.$and as object[]) ?? []), { $or: or }];
    }
    const orders = await this.orderModel
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(300)
      .exec();
    // Drafts holding a critical value jump the Report Builder's queue.
    const critical = new Set(
      (
        await this.resultModel
          .find({
            orderId: { $in: orders.map((o) => o._id) },
            critical: true,
            status: 'draft',
          })
          .select('orderId')
          .lean()
          .exec()
      ).map((r) => r.orderId.toString()),
    );
    return orders.map((o) => ({
      ...this.toResponse(o),
      criticalPending: critical.has(o.id),
    }));
  }

  async get(actor: PartnerActor, id: string) {
    return this.toResponse(await this.load(actor, id));
  }

  async create(
    actor: PartnerActor,
    dto: CreateLabOrderDto,
    origin?: { referral: ReferralDocument; items: LabCatalogItemDocument[] },
  ): Promise<ReturnType<PartnerLabOrdersService['toResponse']>> {
    const patient = await this.patients.assertLinked(actor, dto.patientId);
    const items =
      origin?.items ??
      (await this.catalog.loadForOrder(actor.provider._id, dto.testIds));
    if (dto.appointmentId) {
      const ok = await this.appointmentModel.exists({
        _id: dto.appointmentId,
        providerId: actor.provider._id,
        patientId: patient._id,
      });
      if (!ok)
        throw new BadRequestException(
          'That appointment is not this patient’s booking with your centre',
        );
    }
    const technician = dto.technicianMemberId
      ? await this.activeMember(actor, dto.technicianMemberId)
      : undefined;
    const collector = dto.collectorMemberId
      ? await this.fieldCollector(actor, dto.collectorMemberId)
      : undefined;
    const now = new Date();
    const maxTat = Math.max(...items.map((i) => i.tatHours ?? 24), 0);
    const subtotal = items.reduce((s, i) => s + i.price, 0);
    const pricing = computeLabOrderTotals(
      subtotal,
      dto.discountType ?? dto.payment?.discountType,
      dto.discountValue ?? dto.payment?.discountValue ?? 0,
      dto.gstPct ?? dto.payment?.gstPct ?? 0,
    );
    const order = await this.orderModel.create({
      orderNo: await this.newOrderNo(now),
      providerId: actor.provider._id,
      patientId: patient._id,
      patientName: patient.fullName,
      items: items.map((i) => ({
        testId: i._id,
        code: i.code,
        name: i.name,
        category: i.category,
        price: i.price,
        sampleType: i.sampleType,
        tatHours: i.tatHours,
      })),
      ...pricing,
      source: origin
        ? 'referral'
        : dto.appointmentId
          ? 'appointment'
          : 'walk_in',
      appointmentId: dto.appointmentId
        ? new Types.ObjectId(dto.appointmentId)
        : undefined,
      ...(origin && {
        referralId: origin.referral._id,
        referringProviderId: origin.referral.fromProviderId,
        referringProviderName: origin.referral.fromProviderName,
        referringDoctorName: origin.referral.fromName,
      }),
      sampleCollection: {
        type: dto.collectionType ?? 'lab',
        address: dto.address,
        scheduledAt: dto.scheduledAt ? new Date(dto.scheduledAt) : undefined,
      },
      priority:
        dto.priority ??
        (origin?.referral.priority === ReferralPriority.EMERGENCY
          ? 'stat'
          : origin?.referral.priority === ReferralPriority.URGENT
            ? 'urgent'
            : 'routine'),
      technicianMemberId: technician?._id,
      technicianName: technician?.fullName,
      collectorMemberId: collector?._id,
      collectorName: collector?.fullName,
      dueAt: new Date(now.getTime() + maxTat * 3_600_000),
      notes: dto.notes ?? '',
      statusHistory: [
        {
          at: now,
          status: LabOrderStatus.ORDERED,
          byName: actor.member.fullName,
          note: origin
            ? `From referral ${origin.referral.referralNo}`
            : undefined,
        },
      ],
    });

    await this.notifier.emit(actor.provider._id, {
      trigger: PartnerTrigger.LAB_ORDER_RECEIVED,
      title: 'New lab order',
      message: `{patient} — ${order.items.map((i) => i.name).join(', ')} (${order.orderNo})`,
      patientId: patient.id,
      safeMessage: `New lab order ${order.orderNo} is waiting in your Lab Queue.`,
      route: '/partner/lab/queue',
      params: { orderId: order.id },
      data: {
        orderId: order.id,
        orderNo: order.orderNo,
        tests: order.items.map((i) => i.code),
        priority: order.priority,
      },
      excludeUserId: actor.userId,
    });
    await this.notifications
      .create(patient.id, {
        trigger: 'test_booking_confirmed',
        category: 'appointments',
        title: 'Tests booked',
        message: `${actor.provider.name} booked: ${order.items.map((i) => i.name).join(', ')}${order.sampleCollection.type === 'home' ? ' (home sample collection)' : ''}.`,
        lockScreenText: 'Your test booking is confirmed',
        actionLabel: 'View',
        actionRoute: '/tests',
      })
      .catch(() => undefined);
    for (const m of [technician, collector])
      if (m) await this.tellAssignee(actor, m, order);
    await this.record(actor, order, {
      change: 'created',
      source: order.source,
    });
    return this.toResponse(order);
  }

  async update(actor: PartnerActor, id: string, dto: UpdateLabOrderDto) {
    const order = await this.load(actor, id);
    const changes: Record<string, unknown> = {};
    const newlyAssigned: PartnerMemberDocument[] = [];
    if (dto.technicianMemberId !== undefined) {
      if (dto.technicianMemberId === null) {
        order.technicianMemberId = undefined;
        order.technicianName = undefined;
      } else {
        const m = await this.activeMember(actor, dto.technicianMemberId);
        if (!order.technicianMemberId?.equals(m._id)) newlyAssigned.push(m);
        order.technicianMemberId = m._id;
        order.technicianName = m.fullName;
      }
      changes.technician = order.technicianName ?? null;
    }
    if (dto.collectorMemberId !== undefined) {
      if (dto.collectorMemberId === null) {
        order.collectorMemberId = undefined;
        order.collectorName = undefined;
      } else {
        const m = await this.fieldCollector(actor, dto.collectorMemberId);
        if (!order.collectorMemberId?.equals(m._id)) newlyAssigned.push(m);
        order.collectorMemberId = m._id;
        order.collectorName = m.fullName;
      }
      changes.collector = order.collectorName ?? null;
    }
    if (dto.priority) order.priority = changes.priority = dto.priority;
    if (
      dto.collectionType ||
      dto.address !== undefined ||
      dto.scheduledAt !== undefined
    ) {
      const current = this.plainCollection(order);
      // A new address no longer matches the old pin or route position.
      if (dto.address !== undefined && dto.address !== current.address) {
        delete current.lat;
        delete current.lng;
        delete current.routeSeq;
      }
      order.sampleCollection = {
        ...current,
        ...(dto.collectionType && { type: dto.collectionType }),
        ...(dto.address !== undefined && { address: dto.address }),
        ...(dto.scheduledAt !== undefined && {
          scheduledAt: dto.scheduledAt ? new Date(dto.scheduledAt) : undefined,
        }),
      };
      order.markModified('sampleCollection');
      changes.collection = order.sampleCollection.type;
    }
    if (dto.notes !== undefined) order.notes = dto.notes;
    if (dto.pacsUrl !== undefined)
      order.pacsUrl = changes.pacsUrl = dto.pacsUrl || undefined;
    if (dto.paymentStatus) {
      if (order.payment?.receiptNo && dto.paymentStatus !== 'paid')
        throw new BadRequestException(
          'This order has a receipt. Refund it under Billing instead',
        );
      order.payment = {
        receiptNo: order.payment?.receiptNo,
        status: dto.paymentStatus,
        method: dto.paymentMethod ?? order.payment?.method,
        paidAt:
          dto.paymentStatus === 'paid'
            ? (order.payment?.paidAt ?? new Date())
            : undefined,
      };
      order.markModified('payment');
      changes.payment = dto.paymentStatus;
    }
    await order.save();
    for (const m of newlyAssigned) await this.tellAssignee(actor, m, order);
    if (Object.keys(changes).length) await this.record(actor, order, changes);
    return this.toResponse(order);
  }

  async advance(actor: PartnerActor, id: string, dto: AdvanceLabOrderDto) {
    const order = await this.load(actor, id);
    const target = dto.status as LabOrderStatus;
    if (target === LabOrderStatus.CANCELLED) {
      if (
        ![
          LabOrderStatus.ORDERED,
          LabOrderStatus.SAMPLE_COLLECTED,
          LabOrderStatus.PROCESSING,
        ].includes(order.status)
      ) {
        throw new BadRequestException(
          'Only an order that has no report yet can be cancelled',
        );
      }
    } else {
      const from = FLOW.indexOf(order.status);
      const to = FLOW.indexOf(target);
      if (from < 0 || to <= from)
        throw new BadRequestException(
          `Can't move an order from ${order.status} to ${target}`,
        );
    }
    const now = new Date();
    if (target === LabOrderStatus.SAMPLE_COLLECTED)
      this.markCollected(order, now);
    order.status = target;
    order.statusHistory.push({
      at: now,
      status: target,
      byName: actor.member.fullName,
      note: dto.note,
    });
    await order.save();
    await this.record(actor, order, { change: target });
    return this.toResponse(order);
  }

  /**
   * Vial barcode scan. A new barcode is linked to the order (the first one
   * marks the sample collected); a barcode already on this order confirms the
   * tube; one that belongs to another order is a mix-up. Every scan is logged
   * in Security & Logs.
   */
  async scanSample(actor: PartnerActor, id: string, dto: ScanSampleDto) {
    const order = await this.load(actor, id);
    const barcode = dto.barcode.trim().toUpperCase();
    const now = new Date();
    const other = await this.orderModel
      .findOne({
        providerId: actor.provider._id,
        _id: { $ne: order._id },
        'samples.barcode': barcode,
      })
      .select('orderNo patientName')
      .lean()
      .exec();
    if (other) {
      await this.recordScan(
        actor,
        order,
        AuditAction.PARTNER_LAB_SAMPLE_MISMATCH,
        barcode,
        {
          label: `${order.orderNo} · vial ${barcode} belongs to ${other.orderNo}`,
          belongsTo: other.orderNo,
        },
      );
      return {
        outcome: 'mismatch' as const,
        barcode,
        belongsTo: { orderNo: other.orderNo, patientName: other.patientName },
        order: this.toResponse(order),
      };
    }

    const own = order.samples.find((s) => s.barcode === barcode);
    if (own) {
      own.verifiedAt = now;
      own.verifiedByName = actor.member.fullName;
      if (own.stage === 'labelled') {
        own.stage = 'collected';
        own.events.push({
          at: now,
          stage: 'collected',
          byName: actor.member.fullName,
        });
        this.collectIfOrdered(actor, order, barcode, now);
      }
      order.markModified('samples');
      await order.save();
      await this.recordScan(
        actor,
        order,
        AuditAction.PARTNER_LAB_SAMPLE_SCAN,
        barcode,
        {
          label: `${order.orderNo} · vial ${barcode} · matches`,
          outcome: 'verified',
        },
      );
      return {
        outcome: 'verified' as const,
        barcode,
        belongsTo: null,
        order: this.toResponse(order),
      };
    }

    if (!OPEN.includes(order.status))
      throw new BadRequestException(
        'This order is closed — a new vial can’t be linked to it',
      );
    if (order.samples.length >= MAX_SAMPLES)
      throw new BadRequestException(
        `An order can have up to ${MAX_SAMPLES} vials`,
      );
    order.samples.push({
      barcode,
      linkedAt: now,
      linkedByName: actor.member.fullName,
      stage: 'collected',
      events: [{ at: now, stage: 'collected', byName: actor.member.fullName }],
    });
    if (order.status === LabOrderStatus.ORDERED) {
      this.markCollected(order, now);
      order.status = LabOrderStatus.SAMPLE_COLLECTED;
      order.statusHistory.push({
        at: now,
        status: LabOrderStatus.SAMPLE_COLLECTED,
        byName: actor.member.fullName,
        note: `Vial ${barcode} scanned`,
      });
    }
    await order.save();
    await this.recordScan(
      actor,
      order,
      AuditAction.PARTNER_LAB_SAMPLE_SCAN,
      barcode,
      {
        label: `${order.orderNo} · vial ${barcode} · linked`,
        outcome: 'linked',
      },
    );
    return {
      outcome: 'linked' as const,
      barcode,
      belongsTo: null,
      order: this.toResponse(order),
    };
  }

  /**
   * A scan at a tracking station (collection, reception, analyser, storage,
   * rejection): finds the vial's order by barcode alone and moves it on.
   */
  async trackScan(actor: PartnerActor, dto: TrackScanDto) {
    const barcode = dto.barcode.trim().toUpperCase();
    const stage = dto.stage as SampleStage;
    const note = dto.note?.trim();
    if (stage === 'rejected' && (!note || note.length < 3))
      throw new BadRequestException('Say why the vial is rejected');
    const order = await this.orderModel
      .findOne({ providerId: actor.provider._id, 'samples.barcode': barcode })
      .exec();
    if (!order) return { outcome: 'unknown' as const, barcode };
    const sample = order.samples.find((x) => x.barcode === barcode)!;
    const transit =
      (await this.coldChain.vialTransit(actor.provider._id, [barcode])).get(
        barcode,
      ) ?? null;
    const view = () => ({
      transit,
      order: {
        id: order.id,
        orderNo: order.orderNo,
        patientName: order.patientName,
        status: order.status,
      },
      sample: sampleView(sample),
    });
    const closed = !OPEN.includes(order.status);
    if (closed && stage !== 'stored')
      return { outcome: 'closed' as const, barcode, ...view() };
    if (sample.stage === 'rejected')
      return { outcome: 'rejected_vial' as const, barcode, ...view() };
    if (sample.stage === stage)
      return { outcome: 'already' as const, barcode, ...view() };

    // A scan made while the station was offline keeps the time it happened.
    const now = recentPast(dto.at) ?? new Date();
    const by = actor.member.fullName;
    sample.stage = stage;
    sample.events.push({ at: now, stage, byName: by, ...(note && { note }) });
    order.markModified('samples');
    if (stage === 'collected' || stage === 'received')
      this.collectIfOrdered(actor, order, barcode, now);
    if (stage === 'in_analysis') {
      this.collectIfOrdered(actor, order, barcode, now);
      if (order.status === LabOrderStatus.SAMPLE_COLLECTED) {
        order.status = LabOrderStatus.PROCESSING;
        order.statusHistory.push({
          at: now,
          status: LabOrderStatus.PROCESSING,
          byName: by,
          note: `Vial ${barcode} loaded for analysis`,
        });
      }
    }
    if (stage === 'rejected')
      order.statusHistory.push({
        at: now,
        status: order.status,
        byName: by,
        note: `Vial ${barcode} rejected — ${note}. Recollect.`,
      });
    await order.save();
    await this.recordScan(
      actor,
      order,
      AuditAction.PARTNER_LAB_SAMPLE_SCAN,
      barcode,
      {
        label: `${order.orderNo} · vial ${barcode} · ${STAGE_LABEL[stage]}`,
        outcome: stage,
      },
    );
    return { outcome: 'updated' as const, barcode, ...view() };
  }

  /** Creates barcode labels for an order's vials (one per sample type) and returns every unused label to print. */
  async printLabels(actor: PartnerActor, id: string, dto: PrintLabelsDto) {
    const order = await this.load(actor, id);
    if (!OPEN.includes(order.status))
      throw new BadRequestException('This order is closed');
    const wanted = (dto.sampleTypes ?? labelTypes(order.items))
      .map((t) => t.trim())
      .filter(Boolean);
    if (order.samples.length + wanted.length > MAX_SAMPLES)
      throw new BadRequestException(
        `An order can have up to ${MAX_SAMPLES} vials`,
      );
    const now = new Date();
    let n = order.samples.length;
    for (const sampleType of wanted) {
      let barcode = '';
      do {
        n += 1;
        barcode = labelCode(order.orderNo, n);
      } while (order.samples.some((x) => x.barcode === barcode));
      order.samples.push({
        barcode,
        linkedAt: now,
        linkedByName: actor.member.fullName,
        stage: 'labelled',
        sampleType,
        events: [{ at: now, stage: 'labelled', byName: actor.member.fullName }],
      });
    }
    if (wanted.length) {
      order.markModified('samples');
      await order.save();
      await this.recordScan(
        actor,
        order,
        AuditAction.PARTNER_LAB_SAMPLE_SCAN,
        wanted.length === 1
          ? order.samples[order.samples.length - 1].barcode
          : `${wanted.length} labels`,
        {
          label: `${order.orderNo} · ${wanted.length} label${wanted.length === 1 ? '' : 's'} printed`,
          outcome: 'labelled',
        },
      );
    }
    const tests = order.items.map((i) => i.code || i.name).join(', ');
    return {
      order: this.toResponse(order),
      labels: order.samples
        .filter((x) => x.stage === 'labelled')
        .map((x) => ({
          barcode: x.barcode,
          sampleType: x.sampleType ?? null,
          orderNo: order.orderNo,
          patientName: order.patientName,
          tests,
          printedAt: x.linkedAt.toISOString(),
        })),
    };
  }

  /** Every vial on open (or recently closed) orders, newest scan first. */
  async sampleBoard(actor: PartnerActor, q: SampleBoardQueryDto) {
    const since = new Date(Date.now() - 2 * 86_400_000);
    const orders = await this.orderModel
      .find({
        providerId: actor.provider._id,
        'samples.0': { $exists: true },
        $or: [{ status: { $in: OPEN } }, { updatedAt: { $gte: since } }],
      })
      .sort({ updatedAt: -1 })
      .limit(200)
      .exec();
    const rows = orders.flatMap((o) =>
      o.samples.map((x) => {
        const last = x.events?.[x.events.length - 1];
        return {
          ...sampleView(x),
          orderId: o.id,
          orderNo: o.orderNo,
          patientName: o.patientName,
          orderStatus: o.status,
          lastAt: (last?.at ?? x.linkedAt).toISOString(),
          lastBy: last?.byName ?? x.linkedByName ?? null,
        };
      }),
    );
    const transit = await this.coldChain.vialTransit(
      actor.provider._id,
      rows.map((r) => r.barcode),
    );
    const all = rows.map((r) => ({
      ...r,
      transit: transit.get(r.barcode) ?? null,
    }));
    const filtered =
      q.stage === 'open'
        ? all.filter((r) => r.stage !== 'stored' && r.stage !== 'rejected')
        : q.stage
          ? all.filter((r) => r.stage === q.stage)
          : all;
    return filtered.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }

  /** A home visit marked collected moves an ordered test on to "sample collected". */
  collectFromVisit(actor: PartnerActor, order: LabOrderDocument, now: Date) {
    if (order.status !== LabOrderStatus.ORDERED) return;
    this.markCollected(order, now);
    order.status = LabOrderStatus.SAMPLE_COLLECTED;
    order.statusHistory.push({
      at: now,
      status: LabOrderStatus.SAMPLE_COLLECTED,
      byName: actor.member.fullName,
      note: 'Collected at the home visit',
    });
  }

  /** The first vial collected or received moves an ordered test on to "sample collected". */
  private collectIfOrdered(
    actor: PartnerActor,
    order: LabOrderDocument,
    barcode: string,
    now: Date,
  ) {
    if (order.status !== LabOrderStatus.ORDERED) return;
    this.markCollected(order, now);
    order.status = LabOrderStatus.SAMPLE_COLLECTED;
    order.statusHistory.push({
      at: now,
      status: LabOrderStatus.SAMPLE_COLLECTED,
      byName: actor.member.fullName,
      note: `Vial ${barcode} scanned`,
    });
  }

  /** Records who was told about a critical value, and how (the lab's call-out log). */
  async criticalCallout(
    actor: PartnerActor,
    id: string,
    dto: CriticalCalloutDto,
  ) {
    const order = await this.load(actor, id);
    const critical = await this.resultModel.exists({
      orderId: order._id,
      critical: true,
    });
    if (!critical)
      throw new BadRequestException(
        'This order has no critical value to call out',
      );
    const now = new Date();
    const how = CALLOUT_METHOD[dto.method] ?? '';
    order.criticalCallouts.push({
      at: now,
      notifiedName: dto.notifiedName.trim(),
      method: dto.method,
      readBack: dto.readBack ?? false,
      note: dto.note?.trim() || undefined,
      byName: actor.member.fullName,
    });
    order.statusHistory.push({
      at: now,
      status: order.status,
      byName: actor.member.fullName,
      note: `Critical value called out to ${dto.notifiedName.trim()}${how ? ` ${how}` : ''}${dto.readBack ? ' (read back)' : ''}`,
    });
    await order.save();
    this.live.publish(actor.provider._id, 'lab');
    await this.audit.record({
      actorId: actor.userId,
      action: AuditAction.PARTNER_LAB_CRITICAL_CALLOUT,
      targetType: 'PartnerLabOrder',
      targetId: order.id,
      metadata: {
        providerId: actor.provider.id,
        patientId: order.patientId.toString(),
        orderNo: order.orderNo,
        label: `${order.orderNo} · told ${dto.notifiedName.trim()}${how ? ` ${how}` : ''}${dto.readBack ? ', read back' : ''}`,
        method: dto.method,
        readBack: dto.readBack ?? false,
      },
      ipAddress: actor.ip,
    });
    return this.toResponse(order);
  }

  /**
   * Field collectors who can be sent on home collections: on-duty ones first,
   * then by how many visits they still have to make.
   */
  async collectors(actor: PartnerActor) {
    const providerId = actor.provider._id;
    const [members, pending] = await Promise.all([
      this.memberModel
        .find({ providerId, status: MemberStatus.ACTIVE, fieldCollector: true })
        .exec(),
      this.orderModel.aggregate<{ _id: Types.ObjectId; n: number }>([
        {
          $match: {
            providerId,
            status: LabOrderStatus.ORDERED,
            'sampleCollection.type': 'home',
            collectorMemberId: { $exists: true },
          },
        },
        { $group: { _id: '$collectorMemberId', n: { $sum: 1 } } },
      ]),
    ]);
    const visits = new Map(pending.map((p) => [p._id.toString(), p.n]));
    return members
      .map((m) => ({
        id: m.id,
        fullName: m.fullName,
        phone: m.phone ?? null,
        onDuty: m.onDuty ?? false,
        dutySchedule: (m.dutySchedule ?? []).map((b) => ({
          day: b.day,
          start: b.start,
          end: b.end,
        })),
        pendingVisits: visits.get(m.id) ?? 0,
      }))
      .sort(
        (a, b) =>
          Number(b.onDuty) - Number(a.onDuty) ||
          a.pendingVisits - b.pendingVisits ||
          a.fullName.localeCompare(b.fullName),
      );
  }

  /** Lab Queue KPIs for the diagnostic dashboard. */
  async summary(actor: PartnerActor) {
    const providerId = actor.provider._id;
    const now = new Date();
    const dayStart = new Date(now);
    dayStart.setUTCHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);
    const monthStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    const since30 = new Date(now.getTime() - 30 * 86_400_000);

    const [
      byStatus,
      overdue,
      dueToday,
      homeToday,
      mine,
      delivered30,
      revenue,
      critical30,
      alerts,
      volume,
      coldChainAlerts,
    ] = await Promise.all([
      this.orderModel.aggregate<{ _id: string; n: number }>([
        { $match: { providerId, status: { $in: OPEN } } },
        { $group: { _id: '$status', n: { $sum: 1 } } },
      ]),
      this.orderModel.countDocuments({
        providerId,
        status: { $in: OPEN },
        dueAt: { $lt: now },
      }),
      this.orderModel.countDocuments({
        providerId,
        status: { $in: OPEN },
        dueAt: { $gte: now, $lt: dayEnd },
      }),
      this.orderModel.countDocuments({
        providerId,
        'sampleCollection.type': 'home',
        'sampleCollection.scheduledAt': { $gte: dayStart, $lt: dayEnd },
      }),
      this.orderModel.countDocuments({
        providerId,
        status: { $in: OPEN },
        $or: [
          { technicianMemberId: actor.member._id },
          { collectorMemberId: actor.member._id },
        ],
      }),
      this.orderModel
        .find({ providerId, deliveredAt: { $gte: since30 } })
        .select('createdAt deliveredAt dueAt')
        .lean()
        .exec(),
      this.orderModel.aggregate<{ total: number }>([
        {
          $match: {
            providerId,
            'payment.status': 'paid',
            'payment.paidAt': { $gte: monthStart },
          },
        },
        { $group: { _id: null, total: { $sum: '$total' } } },
      ]),
      this.resultModel.countDocuments({
        providerId,
        critical: true,
        releasedAt: { $gte: since30 },
      }),
      this.inventory.alerts(providerId),
      this.orderModel.aggregate<{ _id: string; n: number }>([
        {
          $match: {
            providerId,
            createdAt: { $gte: since30 },
            status: { $ne: LabOrderStatus.CANCELLED },
          },
        },
        { $unwind: '$items' },
        { $group: { _id: '$items.name', n: { $sum: 1 } } },
        { $sort: { n: -1 } },
        { $limit: 6 },
      ]),
      this.coldChain.alerts(providerId),
    ]);
    const tats = delivered30.map(
      (o) =>
        (o.deliveredAt!.getTime() - (o.createdAt ?? o.deliveredAt!).getTime()) /
        3_600_000,
    );
    const onTime = delivered30.filter(
      (o) => !o.dueAt || o.deliveredAt! <= o.dueAt,
    ).length;
    const counts = Object.fromEntries(byStatus.map((s) => [s._id, s.n]));
    return {
      pipeline: {
        ordered: counts[LabOrderStatus.ORDERED] ?? 0,
        sample_collected: counts[LabOrderStatus.SAMPLE_COLLECTED] ?? 0,
        processing: counts[LabOrderStatus.PROCESSING] ?? 0,
        report_ready: counts[LabOrderStatus.REPORT_READY] ?? 0,
      },
      overdue,
      dueToday,
      homeCollectionsToday: homeToday,
      assignedToMe: mine,
      deliveredLast30: delivered30.length,
      avgTatHours: tats.length
        ? Math.round((tats.reduce((a, b) => a + b, 0) / tats.length) * 10) / 10
        : null,
      onTimeRate: delivered30.length
        ? Math.round((onTime / delivered30.length) * 100)
        : null,
      criticalLast30: critical30,
      revenueThisMonth: revenue[0]?.total ?? 0,
      inventory: alerts,
      topTests: volume.map((v) => ({ name: v._id, count: v.n })),
      // Transport boxes out of range that no supervisor has acknowledged yet.
      coldChainAlerts,
    };
  }

  // ── Imaging (DICOM, ECG waveforms, video loops, slides) ──────────────────

  /**
   * Stores one imaging file on the order. Returns why it was skipped instead
   * when it isn't an imaging file, is too large, or is a DICOM instance the
   * order already has (re-uploading a study folder doesn't duplicate slices).
   */
  private async storeImaging(
    actor: PartnerActor,
    order: LabOrderDocument,
    file: Express.Multer.File,
    description?: string,
  ): Promise<string | null> {
    if (file.size > DICOM_MAX_BYTES) return 'over 60 MB';
    const meta = classifyImaging(file.buffer, file.originalname);
    if (!meta)
      return 'not DICOM, an ECG (aECG/MFER), a video loop or a TIFF/SVS slide';
    if (meta.sopUid && order.imaging.some((f) => f.sopUid === meta.sopUid))
      return 'already attached';
    const fileRef = await this.storage.upload(
      file.buffer,
      file.originalname,
      `imaging-${actor.provider.id}`,
    );
    order.imaging.push({
      _id: new Types.ObjectId(),
      fileRef,
      fileName: file.originalname,
      size: file.size,
      uploadedAt: new Date(),
      uploadedByName: actor.member.fullName,
      description,
      ...meta,
    });
    return null;
  }

  /**
   * Images pushed by a scanner's gateway onto an order already matched to the
   * patient. Stored exactly like an upload; one reason per file, null if kept.
   */
  async attachPushed(
    actor: PartnerActor,
    order: LabOrderDocument,
    files: Express.Multer.File[],
  ): Promise<(string | null)[]> {
    const results: (string | null)[] = [];
    for (const file of files) results.push(await this.storeImaging(actor, order, file));
    if (results.some((r) => r === null)) await order.save();
    return results;
  }

  async addImaging(
    actor: PartnerActor,
    id: string,
    file: Express.Multer.File | undefined,
    description?: string,
  ) {
    const order = await this.load(actor, id);
    if (!file) throw new BadRequestException('Attach an imaging file');
    const skipped = await this.storeImaging(actor, order, file, description);
    if (skipped === 'already attached') return this.toResponse(order);
    if (skipped)
      throw new BadRequestException(`${file.originalname}: ${skipped}`);
    await order.save();
    await this.record(actor, order, {
      change: 'imaging_added',
      file: file.originalname,
    });
    return this.toResponse(order);
  }

  /**
   * A batch of a study folder (CT/MR studies are hundreds of slices): every
   * file is stored or skipped with a reason, then the order is saved once.
   */
  async addImagingBatch(
    actor: PartnerActor,
    id: string,
    files: Express.Multer.File[] | undefined,
  ) {
    const order = await this.load(actor, id);
    if (!files?.length) throw new BadRequestException('Attach imaging files');
    const skipped: { fileName: string; reason: string }[] = [];
    let added = 0;
    for (const file of files) {
      const reason = await this.storeImaging(actor, order, file);
      if (reason) skipped.push({ fileName: file.originalname, reason });
      else added++;
    }
    if (added > 0) {
      await order.save();
      await this.record(actor, order, {
        change: 'imaging_added',
        files: added,
      });
    }
    return { added, skipped, order: this.toResponse(order) };
  }

  /** Uploads or replaces a Referring Doctor's Rx (PDF or image) on a lab order. */
  async attachRx(
    actor: PartnerActor,
    id: string,
    file: Express.Multer.File | undefined,
  ) {
    const order = await this.load(actor, id);
    if (!file?.buffer?.length) {
      throw new BadRequestException('Choose a prescription PDF or image file');
    }
    if (file.size > 10 * 1024 * 1024) {
      throw new BadRequestException('Prescription file must be under 10 MB');
    }
    const buf = file.buffer;
    let mime: string | null = null;
    if (buf.subarray(0, 5).toString('latin1') === '%PDF-') mime = 'application/pdf';
    else if (buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47) mime = 'image/png';
    else if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
      mime = 'image/jpeg';
    else if (
      buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
      buf.subarray(8, 12).toString('latin1') === 'WEBP'
    )
      mime = 'image/webp';
    if (!mime) {
      throw new BadRequestException('Only PDF, JPEG, PNG, or WEBP prescription files are supported');
    }
    const fileRef = await this.storage.upload(
      buf,
      file.originalname,
      `lab-rx-${actor.provider.id}`,
    );
    order.referringRxRef = fileRef;
    order.referringRxName = file.originalname;
    order.referringRxMime = mime;
    await order.save();
    await this.record(actor, order, {
      change: 'referring_rx_attached',
      file: file.originalname,
    });
    return this.toResponse(order);
  }

  /** Reads the uploaded Referring Doctor's Rx for an order. */
  async getRx(actor: PartnerActor, id: string) {
    const order = await this.load(actor, id);
    if (!order.referringRxRef) {
      throw new NotFoundException('No referring prescription attached to this order');
    }
    return {
      buffer: await this.storage.read(order.referringRxRef),
      fileName: order.referringRxName ?? `Referring-Rx-${order.orderNo}`,
      mimeType: order.referringRxMime ?? 'application/octet-stream',
    };
  }

  /** The centre itself, or the organisation that referred the patient, may open a study. */
  async readImaging(actor: PartnerActor, id: string, fileId: string) {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Order not found');
    const order = await this.orderModel.findById(id);
    const own = order?.providerId.equals(actor.provider._id);
    const referrer = order?.referringProviderId?.equals(actor.provider._id);
    if (!order || (!own && !referrer))
      throw new NotFoundException('Order not found');
    if (!actor.permissions.includes(Perm.IMAGING_VIEW))
      throw new ForbiddenException('Your role cannot view imaging');
    const file = order.imaging.find((f) => f._id.toString() === fileId);
    if (!file) throw new NotFoundException('Imaging file not found');
    const buffer = await this.storage.read(file.fileRef);
    await this.recordImagingView(actor, order, file.fileName);
    return {
      buffer,
      fileName: file.fileName,
      mime: file.mime ?? 'application/dicom',
    };
  }

  /** Who drew, changed or removed a measurement on a study (same access as viewing it). */
  async recordMeasurement(
    actor: PartnerActor,
    id: string,
    dto: { action: 'added' | 'modified' | 'removed'; tool: string; value?: string },
  ) {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Order not found');
    const order = await this.orderModel.findById(id);
    const own = order?.providerId.equals(actor.provider._id);
    const referrer = order?.referringProviderId?.equals(actor.provider._id);
    if (!order || (!own && !referrer))
      throw new NotFoundException('Order not found');
    await this.audit.record({
      actorId: actor.userId,
      action: AuditAction.PARTNER_IMAGING_MEASUREMENT,
      targetType: 'PartnerLabOrder',
      targetId: order.id,
      metadata: {
        providerId: actor.provider.id,
        patientId: order.patientId.toString(),
        label: `${order.orderNo}: ${dto.tool} ${dto.action}${dto.value ? ` (${dto.value})` : ''}`,
      },
      ipAddress: actor.ip,
    });
    return { recorded: true };
  }

  /**
   * Opening a study reads every slice, so the view is logged once per person
   * per study per half hour rather than once per slice.
   */
  async recordImagingView(
    actor: PartnerActor,
    order: LabOrderDocument,
    fileName: string,
  ): Promise<void> {
    const recent = await this.auditModel.exists({
      actorId: new Types.ObjectId(actor.userId),
      action: AuditAction.PARTNER_IMAGING_VIEW,
      targetId: order._id,
      createdAt: { $gte: new Date(Date.now() - IMAGING_VIEW_WINDOW_MS) },
    });
    if (recent) return;
    await this.audit.record({
      actorId: actor.userId,
      action: AuditAction.PARTNER_IMAGING_VIEW,
      targetType: 'PartnerLabOrder',
      targetId: order.id,
      metadata: {
        providerId: actor.provider.id,
        patientId: order.patientId.toString(),
        label:
          order.imaging.length > 1
            ? `${order.orderNo} imaging (${order.imaging.length} files)`
            : fileName,
      },
      ipAddress: actor.ip,
    });
  }

  /** Studies a referring organisation can open for its patients. */
  async referredImaging(actor: PartnerActor, patientId?: string) {
    const filter: Record<string, unknown> = {
      referringProviderId: actor.provider._id,
      'imaging.0': { $exists: true },
    };
    if (patientId && Types.ObjectId.isValid(patientId))
      filter.patientId = new Types.ObjectId(patientId);
    const orders = await this.orderModel
      .find(filter)
      .sort({ updatedAt: -1 })
      .limit(100)
      .exec();
    const labs = await this.providerModel
      .find({
        _id: { $in: [...new Set(orders.map((o) => o.providerId.toString()))] },
      })
      .select('name')
      .lean()
      .exec();
    const labName = new Map(labs.map((l) => [l._id.toString(), l.name]));
    return orders.map((o) => ({
      id: o.id,
      orderNo: o.orderNo,
      labName: labName.get(o.providerId.toString()) ?? 'Diagnostic centre',
      patientId: o.patientId.toString(),
      patientName: o.patientName,
      tests: o.items.map((i) => i.name),
      status: o.status,
      pacsUrl: o.pacsUrl ?? null,
      imaging: o.imaging.map((f) => imagingItem(f)),
      createdAt: o.createdAt?.toISOString() ?? null,
    }));
  }

  async removeImaging(actor: PartnerActor, id: string, fileId: string) {
    return this.removeImagingMany(actor, id, [fileId]);
  }

  /** Removes files (e.g. a whole series) from the order and from storage. */
  async removeImagingMany(actor: PartnerActor, id: string, fileIds: string[]) {
    const order = await this.load(actor, id);
    const ids = new Set(fileIds);
    const gone = order.imaging.filter((f) => ids.has(f._id.toString()));
    if (gone.length === 0)
      throw new NotFoundException('Imaging file not found');
    order.imaging = order.imaging.filter((f) => !ids.has(f._id.toString()));
    await order.save();
    await Promise.all(gone.map((f) => this.storage.remove(f.fileRef)));
    await this.record(actor, order, {
      change: 'imaging_removed',
      ...(gone.length === 1
        ? { file: gone[0].fileName }
        : { files: gone.length }),
    });
    return this.toResponse(order);
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  async load(actor: PartnerActor, id: string) {
    const order = Types.ObjectId.isValid(id)
      ? await this.orderModel.findOne({
          _id: id,
          providerId: actor.provider._id,
        })
      : null;
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  private async activeMember(actor: PartnerActor, memberId: string) {
    const m = Types.ObjectId.isValid(memberId)
      ? await this.memberModel.findOne({
          _id: memberId,
          providerId: actor.provider._id,
          status: MemberStatus.ACTIVE,
        })
      : null;
    if (!m)
      throw new BadRequestException(
        'That staff member is not active in your organisation',
      );
    return m;
  }

  /** Home collections go only to staff set up as field collectors. */
  private async fieldCollector(actor: PartnerActor, memberId: string) {
    const m = await this.activeMember(actor, memberId);
    if (!m.fieldCollector)
      throw new BadRequestException(
        `${m.fullName} isn't a field collector — set their role type under Staff first`,
      );
    return m;
  }

  /** Sample collected now; turnaround runs from collection. */
  private markCollected(order: LabOrderDocument, now: Date) {
    order.sampleCollection = {
      ...this.plainCollection(order),
      collectedAt: now,
    };
    order.markModified('sampleCollection');
    const maxTat = Math.max(...order.items.map((i) => i.tatHours ?? 24), 0);
    order.dueAt = new Date(now.getTime() + maxTat * 3_600_000);
  }

  private recordScan(
    actor: PartnerActor,
    order: LabOrderDocument,
    action: AuditAction,
    barcode: string,
    metadata: Record<string, unknown>,
  ) {
    this.live.publish(actor.provider._id, 'lab');
    return this.audit.record({
      actorId: actor.userId,
      action,
      targetType: 'PartnerLabOrder',
      targetId: order.id,
      metadata: {
        providerId: actor.provider.id,
        patientId: order.patientId.toString(),
        orderNo: order.orderNo,
        barcode,
        ...metadata,
      },
      ipAddress: actor.ip,
    });
  }

  private async tellAssignee(
    actor: PartnerActor,
    member: PartnerMemberDocument,
    order: LabOrderDocument,
  ) {
    if (member.userId.toString() === actor.userId) return;
    await this.notifications
      .create(member.userId.toString(), {
        trigger: 'partner_lab_assignment',
        category: 'general',
        title: 'Lab order assigned to you',
        message: `${order.orderNo} · ${order.patientName} · ${order.items.map((i) => i.name).join(', ')}${order.priority !== 'routine' ? ` (${order.priority.toUpperCase()})` : ''}`,
        lockScreenText: 'New assignment',
        actionLabel: 'Open',
        actionRoute: '/partner/lab/queue',
        actionParams: { orderId: order.id },
      })
      .catch(() => undefined);
  }

  /** Everything already in the collection (pin, visit status…), as a plain object to build on. */
  private plainCollection(order: LabOrderDocument): LabCollection {
    const c = (order.toObject() as { sampleCollection?: LabCollection })
      .sampleCollection;
    return { ...(c ?? {}), type: c?.type ?? 'lab' };
  }

  private async newOrderNo(at: Date): Promise<string> {
    const day = at.toISOString().slice(2, 10).replace(/-/g, '');
    for (let i = 0; i < 5; i++) {
      const candidate = `LAB-${day}-${randomBytes(2).toString('hex').toUpperCase()}`;
      if (!(await this.orderModel.exists({ orderNo: candidate })))
        return candidate;
    }
    throw new Error('Could not allocate an order number');
  }

  /** Every order change comes through here, so lab dashboards and queues refresh live. */
  private record(
    actor: PartnerActor,
    order: LabOrderDocument,
    metadata: Record<string, unknown>,
  ) {
    this.live.publish(actor.provider._id, 'lab');
    return this.audit.record({
      actorId: actor.userId,
      action: AuditAction.PARTNER_LAB_ORDER_UPDATE,
      targetType: 'PartnerLabOrder',
      targetId: order.id,
      metadata: {
        providerId: actor.provider.id,
        patientId: order.patientId.toString(),
        label: order.orderNo,
        ...metadata,
      },
      ipAddress: actor.ip,
    });
  }

  toResponse(o: LabOrderDocument) {
    const now = Date.now();
    return {
      id: o.id,
      orderNo: o.orderNo,
      patientId: o.patientId.toString(),
      patientName: o.patientName,
      items: o.items.map((i) => ({
        testId: i.testId.toString(),
        code: i.code,
        name: i.name,
        category: i.category,
        price: i.price,
        sampleType: i.sampleType ?? null,
        tatHours: i.tatHours,
      })),
      subtotal: o.subtotal ?? o.items.reduce((s, i) => s + i.price, 0),
      discountType: o.discountType ?? null,
      discountValue: o.discountValue ?? 0,
      discountAmount: o.discountAmount ?? 0,
      gstPct: o.gstPct ?? 0,
      gstAmount: o.gstAmount ?? 0,
      total: o.total,
      referringRxName: o.referringRxName ?? null,
      source: o.source,
      appointmentId: o.appointmentId?.toString() ?? null,
      referralId: o.referralId?.toString() ?? null,
      referringProviderName: o.referringProviderName ?? null,
      referringDoctorName: o.referringDoctorName ?? null,
      collection: {
        type: o.sampleCollection?.type ?? 'lab',
        address: o.sampleCollection?.address ?? null,
        scheduledAt: o.sampleCollection?.scheduledAt?.toISOString() ?? null,
        collectedAt: o.sampleCollection?.collectedAt?.toISOString() ?? null,
        visitStatus: o.sampleCollection?.visitStatus ?? null,
      },
      priority: o.priority,
      status: o.status,
      technician: o.technicianMemberId
        ? { id: o.technicianMemberId.toString(), name: o.technicianName ?? '' }
        : null,
      collector: o.collectorMemberId
        ? { id: o.collectorMemberId.toString(), name: o.collectorName ?? '' }
        : null,
      dueAt: o.dueAt?.toISOString() ?? null,
      overdue: !!o.dueAt && OPEN.includes(o.status) && o.dueAt.getTime() < now,
      deliveredAt: o.deliveredAt?.toISOString() ?? null,
      vaultRecordId: o.vaultRecordId?.toString() ?? null,
      imaging: o.imaging.map((f) => imagingItem(f)),
      pacsUrl: o.pacsUrl ?? null,
      payment: {
        status: o.payment?.status ?? 'unpaid',
        method: o.payment?.method ?? null,
        paidAt: o.payment?.paidAt?.toISOString() ?? null,
        receiptNo: o.payment?.receiptNo ?? null,
      },
      notes: o.notes,
      history: o.statusHistory.map((h) => ({
        at: h.at.toISOString(),
        status: h.status,
        byName: h.byName ?? null,
        note: h.note ?? null,
      })),
      samples: (o.samples ?? []).map((s) => sampleView(s)),
      criticalCallouts: (o.criticalCallouts ?? []).map((c) => ({
        at: c.at.toISOString(),
        notifiedName: c.notifiedName,
        method: c.method,
        readBack: c.readBack ?? false,
        note: c.note ?? null,
        byName: c.byName ?? null,
      })),
      createdAt: (o.createdAt ?? new Date()).toISOString(),
    };
  }
}
