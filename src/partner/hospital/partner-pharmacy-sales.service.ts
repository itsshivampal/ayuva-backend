import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AuditAction } from '../../audit-log/schemas/audit-log.schema';
import { LiveBus } from '../../common/live/live-bus.service';
import { MedicalRecordType } from '../../core/records/schemas/medical-record.schema';
import { AppNotificationsService } from '../../notifications/app-notifications.service';
import { PatientMedicinesService } from '../clinical/patient-medicines.service';
import { PrescriptionDocument } from '../clinical/schemas/prescription.schema';
import { PartnerDocumentsService } from '../documents/partner-documents.service';
import type { PartnerActor } from '../rbac/partner-perm.guard';
import { Perm } from '../rbac/partner-permissions';
import { PartnerBillPaymentsService } from './partner-bill-payments.service';
import { PartnerChargesService } from './partner-charges.service';
import { PartnerStockService } from './partner-stock.service';
import { DeskPaymentMethod } from './schemas/bill-payment.schema';
import { Dispense, DispenseDocument } from './schemas/dispense.schema';
import {
  StockItem,
  StockItemDocument,
  StoreKind,
} from './schemas/stock-item.schema';
import { randomBytes } from 'node:crypto';
import {
  DispenseBillDto,
  ImportStockDto,
  RecallBatchDto,
  RegisterQueryDto,
  ReturnDispenseDto,
  WalkInPharmacyDto,
} from './dto/stores.dto';
import { saleMoney } from './pharmacy-money';
import { StockReason } from './schemas/stock-move.schema';

const round2 = (n: number) => Math.round(n * 100) / 100;
export const CONTROLLED = ['H1', 'X'];

/** What happens to a hand-over after the stock leaves: its bill, returns, the register, recalls. */
@Injectable()
export class PartnerPharmacySalesService {
  constructor(
    @InjectModel(Dispense.name)
    private readonly dispenseModel: Model<DispenseDocument>,
    @InjectModel(StockItem.name)
    private readonly itemModel: Model<StockItemDocument>,
    private readonly stock: PartnerStockService,
    private readonly charges: PartnerChargesService,
    private readonly receipts: PartnerBillPaymentsService,
    private readonly medicines: PatientMedicinesService,
    private readonly documents: PartnerDocumentsService,
    private readonly notifications: AppNotificationsService,
    private readonly audit: AuditLogService,
    private readonly live: LiveBus,
  ) {}

  /** Bills a hand-over, and puts the medicines in the patient's app. */
  async settle(
    actor: PartnerActor,
    d: DispenseDocument,
    rx: PrescriptionDocument,
    bill?: DispenseBillDto,
  ) {
    if (bill?.to === 'ward' && d.admissionId) {
      for (const l of d.lines)
        if (l.total)
          l.chargeId = await this.charges.addPharmacyLine(
            actor,
            d.admissionId,
            l,
            d.dispenseNo,
          );
      d.billedTo = 'ward';
      await d.save();
    } else if (bill?.to === 'counter' && d.amount > 0) {
      const receipt = await this.receipts.create(actor, {
        patientId: d.patientId?.toString(),
        description: `Pharmacy ${d.dispenseNo}`,
        parts: [
          {
            method: bill.method ?? DeskPaymentMethod.CASH,
            amount: d.amount,
            reference: bill.reference,
          },
        ],
      });
      d.billedTo = 'counter';
      d.receiptId = new Types.ObjectId(receipt.id);
      d.receiptNo = receipt.receiptNo;
      await d.save();
    }
    // An inpatient takes these on the ward; medicines for home are chosen at discharge.
    if (d.admissionId || !d.patientId) return;
    await this.medicines.add(
      d.patientId,
      d.lines
        .filter((l) => l.quantity > 0)
        .map((l) => {
          const item = rx.items[l.rxIndex];
          return {
            name: [item.medicine, item.strength].filter(Boolean).join(' '),
            dosage: item.dose ?? '',
            frequency: item.frequency,
            duration: item.duration,
          };
        }),
    );
    if (d.billedTo === 'counter')
      await this.documents.deliverToVault({
        patientId: d.patientId,
        buffer: await this.billBuffer(actor, d),
        fileName: `Pharmacy bill ${d.dispenseNo}.pdf`,
        type: MedicalRecordType.PRESCRIPTION,
        providerName: actor.provider.name,
        tags: ['bill'],
        notification: {
          trigger: 'pharmacy_bill',
          title: 'Pharmacy bill',
          message: `Your pharmacy bill from ${actor.provider.name} is in your records.`,
          lockScreenText: 'New document',
        },
      });
  }

  async billPdf(actor: PartnerActor, id: string) {
    const d = await this.load(actor, id);
    return {
      buffer: await this.billBuffer(actor, d),
      fileName: `Pharmacy bill ${d.dispenseNo}.pdf`,
    };
  }

  /** Unopened units go back to the same batch, and the money back to the patient or the ward bill. */
  async giveBack(actor: PartnerActor, id: string, dto: ReturnDispenseDto) {
    const d = await this.load(actor, id);
    const plan = dto.lines.map((r) => {
      const line = d.lines.find((l) => l.rxIndex === r.rxIndex);
      if (!line?.itemId) throw new BadRequestException('That was not supplied');
      const left = line.quantity - (line.returned ?? 0);
      if (r.quantity > left)
        throw new BadRequestException(
          `Only ${left} ${line.unit ?? ''} of ${line.itemName} can come back`,
        );
      return { line, quantity: r.quantity };
    });
    let money = 0;
    for (const { line, quantity } of plan) {
      const value = round2(
        ((line.total ?? 0) * quantity) / Math.max(1, line.quantity),
      );
      await this.stock.putBack(
        actor,
        StoreKind.PHARMACY,
        line.itemId!.toString(),
        line.batches,
        quantity,
        d.prescriptionId
          ? {
              type: 'prescription',
              id: d.prescriptionId.toString(),
              label: d.dispenseNo,
            }
          : {
              type: 'patient',
              id: d.patientId?.toString(),
              label: d.dispenseNo,
            },
        dto.reason,
      );
      line.returned = (line.returned ?? 0) + quantity;
      money = round2(money + value);
      if (d.billedTo === 'ward' && line.chargeId)
        line.chargeId = await this.charges.reducePharmacyLine(
          actor,
          line.chargeId,
          line,
          `${quantity} returned to pharmacy`,
        );
    }
    let refundNo: string | undefined;
    if (d.billedTo === 'counter' && d.receiptId && money > 0)
      refundNo = await this.receipts.refund(actor, d.receiptId.toString(), {
        amount: money,
        method: dto.method ?? DeskPaymentMethod.CASH,
        reason: `Returned medicines: ${dto.reason}`,
      });
    d.markModified('lines');
    await d.save();
    await this.log(
      actor,
      d.id as string,
      `${d.dispenseNo}: medicines returned`,
    );
    return { amount: d.billedTo ? money : 0, refundNo: refundNo ?? null };
  }

  /** Schedule H1 and X hand-overs, as the register must show them. */
  async register(actor: PartnerActor, q: RegisterQueryDto) {
    const from = new Date(`${q.from}T00:00:00+05:30`);
    const to = new Date(new Date(`${q.to}T00:00:00+05:30`).getTime() + 864e5);
    const rows = await this.dispenseModel
      .find({
        providerId: actor.provider._id,
        createdAt: { $gte: from, $lt: to },
        'lines.schedule': { $in: CONTROLLED },
      })
      .sort({ createdAt: 1 })
      .limit(2000)
      .exec();
    return rows.flatMap((d) =>
      d.lines
        .filter((l) => CONTROLLED.includes(l.schedule ?? '') && l.quantity > 0)
        .map((l) => ({
          at: d.createdAt!.toISOString(),
          dispenseNo: d.dispenseNo,
          rxNumber: d.rxNumber,
          medicine: l.itemName ?? l.medicine,
          schedule: l.schedule!,
          batches: l.batches.map((b) => b.batchNo).join(', '),
          quantity: l.quantity - (l.returned ?? 0),
          unit: l.unit ?? '',
          patientName: d.patientName,
          patientIdSeen: d.patientIdSeen ?? '',
          doctorName: d.doctorName ?? '',
          doctorRegistration: d.doctorRegistration ?? '',
          byName: d.byName ?? '',
        })),
    );
  }

  async registerPdf(actor: PartnerActor, q: RegisterQueryDto) {
    return {
      buffer: this.documents.controlledRegisterPdf(
        await this.register(actor, q),
        `${q.from} to ${q.to}`,
        actor.provider,
        await this.documents.brand(actor.provider),
      ),
      fileName: `Controlled drugs ${q.from} to ${q.to}.pdf`,
    };
  }

  /** Stops a batch being issued and tells everyone who was given it. */
  async recall(actor: PartnerActor, id: string, dto: RecallBatchDto) {
    const item = await this.stock.load(actor, StoreKind.PHARMACY, id);
    const batch = item.batches.find((b) => b._id.toString() === dto.batchId);
    if (!batch) throw new NotFoundException('Batch not found');
    if (batch.recalledAt)
      throw new BadRequestException('This batch is already recalled');
    await this.itemModel
      .updateOne(
        { _id: item._id, 'batches._id': batch._id },
        {
          $set: {
            'batches.$.recalledAt': new Date(),
            'batches.$.recallReason': dto.reason,
          },
        },
      )
      .exec();
    const given = await this.dispenseModel
      .find({
        providerId: actor.provider._id,
        lines: {
          $elemMatch: { itemId: item._id, 'batches.batchNo': batch.batchNo },
        },
      })
      .sort({ createdAt: -1 })
      .exec();
    const people = new Map(
      given.map((d) => [d.patientId?.toString() ?? d.patientName, d]),
    );
    for (const d of people.values())
      if (d.patientId)
        await this.notifications
          .create(d.patientId.toString(), {
            trigger: 'medicine_recall',
            category: 'general',
            title: 'Stop taking a recalled medicine',
            message: `${actor.provider.name} is recalling ${item.name}, batch ${batch.batchNo}. Stop taking it and contact the pharmacy${actor.provider.phone ? ` on ${actor.provider.phone}` : ''}.`,
            lockScreenText: 'Important message from your pharmacy',
            actionRoute: '/meds',
          })
          .catch(() => undefined);
    await this.log(
      actor,
      item.id as string,
      `${item.name} ${batch.batchNo} recalled: ${dto.reason}`,
      'StockItem',
    );
    this.live.publish(actor.provider._id, 'pharmacy');
    return {
      item: this.stock.toResponse(
        await this.stock.load(actor, StoreKind.PHARMACY, id),
        new Date(),
      ),
      notified: people.size,
      // Who took what is for pharmacists; the store manager only needs the count.
      patients: actor.permissions.includes(Perm.PHARMACY_DISPENSE)
        ? [...people.values()].map((d) => d.patientName)
        : [],
    };
  }

  /** A wholesaler's delivery as rows: finds or adds each medicine, then receives its batch. */
  async import(actor: PartnerActor, dto: ImportStockDto) {
    const results: { row: number; name: string; error: string | null }[] = [];
    for (const [i, r] of dto.rows.entries()) {
      try {
        const clean = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const same = (s?: string) =>
          s ? new RegExp(`^${clean(s)}$`, 'i') : null;
        const known = await this.itemModel
          .findOne({
            providerId: actor.provider._id,
            store: StoreKind.PHARMACY,
            name: same(r.name),
            ...(r.strength && { strength: same(r.strength) }),
          })
          .exec();
        const id =
          (known?.id as string | undefined) ??
          (
            await this.stock.create(actor, StoreKind.PHARMACY, {
              name: r.name,
              strength: r.strength,
              form: r.form,
              schedule: r.schedule,
              unit: r.unit || 'tablets',
              taxPct: r.taxPct,
            })
          ).id;
        await this.stock.receive(actor, StoreKind.PHARMACY, id as string, {
          batchNo: r.batchNo,
          expiryDate: r.expiryDate,
          quantity: r.quantity,
          mrp: r.mrp,
          unitCost: r.unitCost,
          supplier: r.supplier,
          invoiceNo: r.invoiceNo,
        });
        results.push({ row: i, name: r.name, error: null });
      } catch (err) {
        results.push({
          row: i,
          name: r.name,
          error: err instanceof Error ? err.message : 'Could not be added',
        });
      }
    }
    return results;
  }

  /** Direct OTC / walk-in bill without an e-prescription (FEFO batch deduction + receipt or ward bill). */
  async walkInBill(actor: PartnerActor, dto: WalkInPharmacyDto) {
    const taken: Array<{
      item: StockItemDocument;
      picks: Array<{
        batchId: string;
        batchNo: string;
        expiryDate: Date | null;
        quantity: number;
        mrp?: number;
        serials?: string[];
      }>;
      undo: () => Promise<void>;
    }> = [];
    const dispenseNo = `DSP-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${randomBytes(2).toString('hex').toUpperCase()}`;
    try {
      const lines: DispenseDocument['lines'] = [];
      for (let idx = 0; idx < dto.lines.length; idx++) {
        const l = dto.lines[idx];
        const t = await this.stock.take(
          actor,
          StoreKind.PHARMACY,
          l.stockItemId,
          l.quantity,
        );
        taken.push(t);
        const gross = t.picks.reduce(
          (sum, p) => sum + p.quantity * (p.mrp ?? 0),
          0,
        );
        const money = saleMoney(gross, t.item.taxPct ?? 0);
        lines.push({
          rxIndex: idx,
          medicine: t.item.name,
          itemId: t.item._id,
          itemName: t.item.name,
          quantity: l.quantity,
          unit: t.item.unit,
          batches: t.picks.map((p) => ({
            batchNo: p.batchNo,
            expiryDate: p.expiryDate ?? undefined,
            quantity: p.quantity,
            mrp: p.mrp,
          })),
          complete: true,
          substituted: false,
          schedule: t.item.schedule,
          taxPct: t.item.taxPct ?? 0,
          tax: money.tax,
          total: money.total,
        });
      }
      const amount = round2(lines.reduce((s, l) => s + (l.total ?? 0), 0));
      const d = await this.dispenseModel.create({
        dispenseNo,
        providerId: actor.provider._id,
        rxNumber: 'WALK-IN',
        ...(dto.admissionId
          ? { admissionId: new Types.ObjectId(dto.admissionId) }
          : {}),
        ...(dto.patientId
          ? { patientId: new Types.ObjectId(dto.patientId) }
          : {}),
        patientName: dto.patientName.trim(),
        lines,
        amount,
        note: dto.note?.trim() || undefined,
        byMemberId: actor.member._id,
        byName: actor.member.fullName,
      });
      for (const t of taken) {
        await this.stock.recordIssue(actor, StoreKind.PHARMACY, t, {
          reason: 'dispensed',
          ref: {
            type: 'patient',
            id: dto.patientId,
            label: dispenseNo,
          },
          patientName: dto.patientName.trim(),
          ...(dto.admissionId
            ? { admissionId: new Types.ObjectId(dto.admissionId) }
            : {}),
        });
      }
      if (dto.bill.to === 'ward' && d.admissionId) {
        for (const l of d.lines)
          if (l.total)
            l.chargeId = await this.charges.addPharmacyLine(
              actor,
              d.admissionId,
              l,
              d.dispenseNo,
            );
        d.billedTo = 'ward';
        await d.save();
      } else if (d.amount > 0) {
        const receipt = await this.receipts.create(actor, {
          ...(d.patientId ? { patientId: d.patientId.toString() } : { patientName: d.patientName }),
          description: `Pharmacy Walk-In ${d.dispenseNo}`,
          parts: [
            {
              method: dto.bill.method ?? DeskPaymentMethod.CASH,
              amount: d.amount,
              reference: dto.bill.reference,
            },
          ],
        });
        d.billedTo = 'counter';
        d.receiptId = new Types.ObjectId(receipt.id);
        d.receiptNo = receipt.receiptNo;
        await d.save();
      }
      await this.log(actor, d.id, `Walk-in bill ${d.dispenseNo}`);
      this.live.publish(actor.provider._id, 'pharmacy');
      return {
        id: d.id,
        dispenseNo: d.dispenseNo,
        amount: d.amount,
        receiptNo: d.receiptNo ?? null,
        billedTo: d.billedTo ?? null,
      };
    } catch (err) {
      for (const t of taken) await t.undo().catch(() => undefined);
      throw err;
    }
  }

  private async billBuffer(actor: PartnerActor, d: DispenseDocument) {
    return this.documents.pharmacyBillPdf(
      d,
      actor.provider,
      await this.documents.brand(actor.provider),
    );
  }

  private async load(actor: PartnerActor, id: string) {
    const d = Types.ObjectId.isValid(id)
      ? await this.dispenseModel
          .findOne({ _id: id, providerId: actor.provider._id })
          .exec()
      : null;
    if (!d) throw new NotFoundException('Hand-over not found');
    return d;
  }

  private log(
    actor: PartnerActor,
    id: string,
    label: string,
    targetType = 'Dispense',
  ) {
    return this.audit.record({
      actorId: actor.userId,
      action: AuditAction.PARTNER_STOCK_UPDATE,
      targetType,
      targetId: id,
      metadata: { providerId: actor.provider.id, label },
      ipAddress: actor.ip,
    });
  }
}
