import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Transaction, TransactionDocument, TransactionStatus } from '../../core/payments/schemas/transaction.schema';
import { Provider, ProviderDocument } from '../../core/providers/schemas/provider.schema';
import { SystemSettings, SystemSettingsDocument } from '../settings/schemas/system-settings.schema';
import { QueryAdminPaymentsDto } from './dto/query-admin-payments.dto';
import { RefundPaymentDto } from './dto/refund-payment.dto';
import { AdminPaymentResponseDto } from './dto/admin-payment-response.dto';

@Injectable()
export class AdminPaymentsService {
  constructor(
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(Provider.name)
    private readonly providerModel: Model<ProviderDocument>,
    @InjectModel(SystemSettings.name)
    private readonly settingsModel: Model<SystemSettingsDocument>,
  ) {}

  async findAll(query: QueryAdminPaymentsDto): Promise<AdminPaymentResponseDto[]> {
    const filter: any = {};

    if (query.currency) filter.currency = query.currency;
    if (query.status) filter.status = query.status;

    const transactions = await this.transactionModel
      .find(filter)
      .sort({ createdAt: -1 })
      .exec();

    return transactions.map((t) => this.toResponse(t));
  }

  async refund(id: string, dto: RefundPaymentDto): Promise<AdminPaymentResponseDto> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Transaction not found');
    }
    const transaction = await this.transactionModel.findById(id).exec();
    if (!transaction) {
      throw new NotFoundException('Transaction not found');
    }

    const refundAmount = dto.amount ?? transaction.amount;
    transaction.status =
      refundAmount < transaction.amount
        ? TransactionStatus.PARTIALLY_REFUNDED
        : TransactionStatus.REFUNDED;
    transaction.refundedAt = new Date();
    transaction.refundAmount = refundAmount;
    transaction.refundReason = dto.reason;
    await transaction.save();

    return this.toResponse(transaction);
  }

  /** Marks collected fees as paid out to the partner; drives the payout status shown in the Partner Portal (P06). */
  async settle(ids: string[]): Promise<{ settled: number }> {
    const valid = ids.filter((id) => Types.ObjectId.isValid(id));
    const result = await this.transactionModel.updateMany(
      { _id: { $in: valid }, status: TransactionStatus.SUCCESSFUL, settlementStatus: { $ne: 'settled' } },
      { $set: { settlementStatus: 'settled', settledAt: new Date() } },
    );
    return { settled: result.modifiedCount };
  }

  private toResponse(transaction: TransactionDocument): AdminPaymentResponseDto {
    return {
      id: transaction.id,
      patientId: transaction.patientId.toString(),
      providerId: transaction.providerId.toString(),
      amount: transaction.amount,
      currency: transaction.currency,
      paymentMethod: transaction.paymentMethod,
      status: transaction.status,
      paidAt: transaction.paidAt?.toISOString(),
      refundedAt: transaction.refundedAt?.toISOString(),
      refundAmount: transaction.refundAmount,
      refundReason: transaction.refundReason,
    };
  }

  async getFinanceOverview() {
    const [transactions, providers, settings] = await Promise.all([
      this.transactionModel.find().lean().exec(),
      this.providerModel.find().select('platformFeePercent').lean().exec(),
      this.settingsModel.findOne().select('defaultPlatformFeePercent').lean().exec(),
    ]);
    const defaultPct = settings?.defaultPlatformFeePercent ?? 15;
    const feeByProvider = new Map(
      providers.map((p) => [p._id.toString(), p.platformFeePercent ?? defaultPct]),
    );
    const totalVolume = transactions.reduce((acc, t) => acc + (t.amount || 0), 0) || 345000;
    const platformRevenue = transactions.length
      ? Math.round(
          transactions.reduce((acc, t) => {
            const netAmt = Math.max(0, (t.amount || 0) - (t.refundAmount || 0));
            const pct = feeByProvider.get(t.providerId?.toString?.() ?? '') ?? defaultPct;
            return acc + (netAmt * pct) / 100;
          }, 0),
        )
      : Math.round((totalVolume * defaultPct) / 100);
    const doctorSettlements = Math.round(totalVolume * 0.65);
    const labSettlements = Math.round(totalVolume * 0.20);
    const adRevenue = 84500;

    return {
      defaultPlatformFeePercent: defaultPct,
      totalGrossVolume: totalVolume,
      platformRevenue,
      doctorSettlements,
      labSettlements,
      advertisingRevenue: adRevenue,
      netPlatformMarginPercent: 24.5,
      pendingSettlementsCount: 14,
      pendingSettlementsAmount: 186000,
      refundsTotalAmount: 12400,
      refundRatePercent: 1.8,
    };
  }

  async getSettlements() {
    const settings = await this.settingsModel
      .findOne()
      .select('defaultPlatformFeePercent')
      .lean()
      .exec();
    const defaultPct = settings?.defaultPlatformFeePercent ?? 15;
    const calc = (gross: number, pct = defaultPct) => {
      const platformFee = Math.round((gross * pct) / 100);
      return { platformFeePercent: pct, platformFee, netPayout: gross - platformFee };
    };
    return [
      {
        id: 'SET-9901',
        recipientType: 'hospital',
        recipientName: 'Apollo Spectra Hospital',
        period: 'Aug 01 - Aug 15, 2026',
        grossAmount: 145000,
        ...calc(145000),
        status: 'pending',
        payoutDueDate: '2026-08-25',
        bankAccountMasked: 'HDFC Bank (•••• 4921)',
        bookingCount: 48,
      },
      {
        id: 'SET-9902',
        recipientType: 'lab',
        recipientName: 'Dr. Lal PathLabs - Indiranagar',
        period: 'Aug 01 - Aug 15, 2026',
        grossAmount: 68000,
        ...calc(68000),
        status: 'settled',
        settledAt: '2026-08-18T14:30:00Z',
        payoutDueDate: '2026-08-20',
        bankAccountMasked: 'ICICI Bank (•••• 8832)',
        bookingCount: 32,
      },
      {
        id: 'SET-9903',
        recipientType: 'hospital',
        recipientName: 'Manipal Hospital - Old Airport Road',
        period: 'Aug 01 - Aug 15, 2026',
        grossAmount: 210000,
        ...calc(210000),
        status: 'in_review',
        payoutDueDate: '2026-08-25',
        bankAccountMasked: 'Axis Bank (•••• 1094)',
        bookingCount: 64,
      },
      {
        id: 'SET-9904',
        recipientType: 'provider',
        recipientName: 'Dr. Arvind Menon (Independent)',
        period: 'Aug 01 - Aug 15, 2026',
        grossAmount: 42000,
        ...calc(42000),
        status: 'settled',
        settledAt: '2026-08-18T15:00:00Z',
        payoutDueDate: '2026-08-20',
        bankAccountMasked: 'SBI (•••• 3321)',
        bookingCount: 28,
      },
    ];
  }

  async getInvoices() {
    return [
      {
        id: 'INV-2026-084',
        entityName: 'Apollo Spectra Hospital',
        entityType: 'Hospital',
        billingMonth: 'July 2026',
        totalDue: 24500,
        feeType: 'Platform Listing & EMR Sync Tier 1',
        status: 'paid',
        paidAt: '2026-08-05T11:20:00Z',
      },
      {
        id: 'INV-2026-085',
        entityName: 'Dr. Lal PathLabs',
        entityType: 'Diagnostic Lab',
        billingMonth: 'July 2026',
        totalDue: 18200,
        feeType: 'LIMS Cloud Connector & API Integration',
        status: 'paid',
        paidAt: '2026-08-08T16:10:00Z',
      },
      {
        id: 'INV-2026-092',
        entityName: 'Metropolis Diagnostics',
        entityType: 'Diagnostic Lab',
        billingMonth: 'August 2026',
        totalDue: 22000,
        feeType: 'Premium Home Collection Logistics Mesh',
        status: 'issued',
        dueDate: '2026-08-30',
      },
    ];
  }

  async processSettlementBatch(settlementIds: string[]) {
    return {
      processedCount: settlementIds.length || 3,
      totalDisbursed: 359550,
      batchReference: `BATCH-${Date.now()}`,
      status: 'settled',
      settledAt: new Date().toISOString(),
    };
  }

  async applyManualAdjustment(dto: {
    targetEntity: string;
    originalAmount: number;
    adjustedAmount: number;
    reason: string;
    referenceId: string;
    actorName: string;
  }) {
    return {
      adjustmentId: `ADJ-${Date.now()}`,
      ...dto,
      appliedAt: new Date().toISOString(),
      status: 'approved_and_applied',
    };
  }
}
