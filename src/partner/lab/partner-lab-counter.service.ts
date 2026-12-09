import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as QRCode from 'qrcode';
import { PartnerDocumentsService } from '../documents/partner-documents.service';
import { PartnerBillPaymentsService } from '../hospital/partner-bill-payments.service';
import type { PartnerActor } from '../rbac/partner-perm.guard';
import { CreateLabOrderDto, LabPaymentDto } from './dto/lab.dto';
import {
  computeLabOrderTotals,
  PartnerLabOrdersService,
} from './partner-lab-orders.service';
import {
  LabOrderDocument,
  LabOrderStatus,
  PartnerLabOrder,
} from './schemas/lab-order.schema';

/** The diagnostic centre's counter: orders paid for on the spot, receipts and collection slips. */
@Injectable()
export class PartnerLabCounterService {
  constructor(
    @InjectModel(PartnerLabOrder.name)
    private readonly orderModel: Model<LabOrderDocument>,
    private readonly orders: PartnerLabOrdersService,
    private readonly receipts: PartnerBillPaymentsService,
    private readonly documents: PartnerDocumentsService,
  ) {}

  async create(actor: PartnerActor, dto: CreateLabOrderDto) {
    const order = await this.orders.create(actor, dto);
    return dto.payment && order.total > 0
      ? this.pay(actor, order.id, dto.payment)
      : order;
  }

  /** Takes the order's full price and gives a receipt. */
  async pay(actor: PartnerActor, id: string, dto: LabPaymentDto) {
    const order = await this.orders.load(actor, id);
    if (order.status === LabOrderStatus.CANCELLED)
      throw new BadRequestException('This order was cancelled');
    const baseSub =
      order.subtotal || order.items.reduce((s, i) => s + i.price, 0);
    const hasPricingAdjust =
      dto.discountValue !== undefined ||
      dto.discountType !== undefined ||
      dto.gstPct !== undefined;
    const pricing = hasPricingAdjust
      ? computeLabOrderTotals(
          baseSub,
          dto.discountType ?? order.discountType,
          dto.discountValue ?? order.discountValue ?? 0,
          dto.gstPct ?? order.gstPct ?? 0,
        )
      : {
          subtotal: baseSub,
          discountType: order.discountType,
          discountValue: order.discountValue ?? 0,
          discountAmount: order.discountAmount ?? 0,
          gstPct: order.gstPct ?? 0,
          gstAmount: order.gstAmount ?? 0,
          total: order.total,
        };
    if (!pricing.total)
      throw new BadRequestException('There is nothing to pay on this order');
    // Claimed first, so two people at the counter can't both charge the patient.
    const claimed = await this.orderModel
      .updateOne(
        { _id: order._id, 'payment.status': 'unpaid' },
        {
          $set: {
            ...pricing,
            payment: { status: 'paid', method: dto.method, paidAt: new Date() },
          },
        },
      )
      .exec();
    if (!claimed.modifiedCount)
      throw new BadRequestException('This order is already settled');
    try {
      const receipt = await this.receipts.create(actor, {
        patientId: order.patientId.toString(),
        description:
          `${order.orderNo}: ${order.items.map((i) => i.name).join(', ')}`.slice(
            0,
            200,
          ),
        parts: [
          {
            method: dto.method,
            amount: pricing.total,
            reference: dto.reference,
          },
        ],
      });
      await this.orderModel
        .updateOne(
          { _id: order._id },
          { $set: { 'payment.receiptNo': receipt.receiptNo } },
        )
        .exec();
    } catch (err) {
      await this.orderModel
        .updateOne(
          { _id: order._id },
          { $set: { payment: { status: 'unpaid' } } },
        )
        .exec();
      throw err;
    }
    return this.orders.get(actor, id);
  }

  /** Itemised bill, with a QR of the order number for the collection counter. */
  async slip(actor: PartnerActor, id: string) {
    const order = await this.orders.load(actor, id);
    const qr = QRCode.create(order.orderNo, { errorCorrectionLevel: 'M' });
    return {
      fileName: `${order.orderNo} ${order.patientName}.pdf`,
      buffer: this.documents.labSlipPdf(
        order,
        qr.modules,
        actor.provider,
        await this.documents.brand(actor.provider),
      ),
    };
  }
}
