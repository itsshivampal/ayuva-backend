import type { BillPaymentDocument } from '../hospital/schemas/bill-payment.schema';
import type { TransactionDocument } from '../../core/payments/schemas/transaction.schema';
import type { InsuranceClaimDocument } from '../hospital/schemas/insurance-claim.schema';
import type { CaseEntryDocument } from '../hospital/schemas/case-file.schema';
import type { DispenseDocument } from '../hospital/schemas/dispense.schema';
import type { AppointmentDocument } from '../../core/appointments/schemas/appointment.schema';
import type { VisitView } from '../visits/visit-view';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  MedicalRecord,
  MedicalRecordDocument,
  MedicalRecordKind,
  MedicalRecordType,
  consentTokenFor,
} from '../../core/records/schemas/medical-record.schema';
import { ProviderDocument } from '../../core/providers/schemas/provider.schema';
import { User, UserDocument } from '../../core/users/schemas/user.schema';
import { StorageService } from '../../storage/storage.service';
import { AppNotificationsService } from '../../notifications/app-notifications.service';
import {
  PdfBuilder,
  PdfJpeg,
  Rgb,
  parseJpeg,
} from '../../common/pdf/simple-pdf';
import {
  PrescriptionDocument,
  PrescriptionStatus,
} from '../clinical/schemas/prescription.schema';
import { ConsultationNoteDocument } from '../clinical/schemas/consultation-note.schema';
import { LabOrderDocument } from '../lab/schemas/lab-order.schema';
import { LabResultDocument } from '../lab/schemas/lab-result.schema';
import { AdmissionDocument } from '../hospital/schemas/admission.schema';
import type { CaseFile } from '../hospital/partner-case-file.service';
import type { ConsentDocument } from '../hospital/schemas/case-file.schema';
import type { LisSampleDocument } from '../hospital/schemas/lis-sample.schema';
import { ReferralDocument } from '../referrals/schemas/referral.schema';
import { nablLine } from './partner-letterhead.service';
import {
  SKETCH_H,
  SKETCH_TEMPLATES,
  SKETCH_W,
} from '../clinical/sketch-templates';

/** Resolved letterhead assets (the logo is read from storage once per document). */
export interface DocBrand {
  logo?: PdfJpeg;
  /** The prescriber's signature image (prescriptions only). */
  signature?: PdfJpeg;
}

export interface VaultDelivery {
  patientId: Types.ObjectId | string;
  buffer: Buffer;
  fileName: string;
  mimeType?: string;
  type: MedicalRecordType;
  providerName: string;
  /** What this is, in the patient's words ("MRI Brain"): the vault shows this, not the file name. */
  procedureType?: string;
  attendingPhysician?: string;
  recordDate?: Date;
  tags?: string[];
  appointmentId?: Types.ObjectId | string;
  notification: {
    trigger: string;
    title: string;
    message: string;
    lockScreenText: string;
  };
}

/** The client's regulatory wording, printed on every clinical PDF (and shown in the portal and app). */
export const AI_SUPPORT_DISCLAIMER =
  'Ayuva AI acts strictly as an operational support gateway. All clinical diagnostics, drug selections, and verification signatures represent supportive insights and require direct human clinician validation before release.';

const fmtDate = (d?: Date | null) =>
  d
    ? d.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : '—';
/** Clock time where the provider is (SLOT_TIMEZONE), with the zone named: "3 Dec 2026, 10:00 IST". */
const fmtDateTime = (d?: Date | null) =>
  d
    ? d.toLocaleString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        timeZoneName: 'short',
        timeZone: process.env.SLOT_TIMEZONE ?? 'Asia/Kolkata',
      })
    : '—';

/**
 * Clinical documents a partner sends to a patient: renders the PDF and files
 * it in the patient's Medical Vault (encrypted like any upload), then posts
 * the in-app notification. The vault is the patient's, so these records are
 * fully under the patient's control afterwards (share, delete, download).
 */
/** A picture ready to print on a report. */
export interface ReportImage {
  jpeg: PdfJpeg;
  caption: string;
  forPatient: boolean;
  patientNote: string;
}

@Injectable()
export class PartnerDocumentsService {
  private readonly logger = new Logger(PartnerDocumentsService.name);

  constructor(
    @InjectModel(MedicalRecord.name)
    private readonly recordModel: Model<MedicalRecordDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly storage: StorageService,
    private readonly notifications: AppNotificationsService,
  ) {}

  /** Loads the organisation's logo for its documents; a missing or unreadable logo is skipped. */
  async brand(
    provider: ProviderDocument,
    signatureRef?: string,
  ): Promise<DocBrand> {
    const out: DocBrand = {};
    const ref = provider.letterhead?.logoRef;
    if (ref) {
      try {
        const logo = parseJpeg(await this.storage.read(ref));
        if (logo) out.logo = logo;
      } catch (err) {
        this.logger.warn(
          `Letterhead logo unreadable for ${provider.id}: ${String(err)}`,
        );
      }
    }
    if (signatureRef) {
      try {
        const signature = parseJpeg(await this.storage.read(signatureRef));
        if (signature) out.signature = signature;
      } catch (err) {
        // The slip still carries the typed signature lines and the hash.
        this.logger.warn(`Signature image unreadable: ${String(err)}`);
      }
    }
    return out;
  }

  /** An encrypted file this service's documents reference (e.g. a signature image). */
  readFile(ref: string): Promise<Buffer> {
    return this.storage.read(ref);
  }

  async deliverToVault(d: VaultDelivery): Promise<MedicalRecordDocument> {
    const patientId = d.patientId.toString();
    const fileRef = await this.storage.upload(d.buffer, d.fileName, patientId);
    const patient = await this.userModel
      .findById(patientId)
      .select('consent')
      .lean()
      .exec();
    const record = await this.recordModel.create({
      patientId: new Types.ObjectId(patientId),
      fileRef,
      originalFileName: d.fileName,
      // Generated by the platform (e.g. "Prescription RX-0042.pdf"), so no device details to hide.
      systemFileName: d.fileName,
      consentToken: consentTokenFor(patientId, patient?.consent, 'ingestion'),
      mimeType: d.mimeType ?? 'application/pdf',
      type: d.type,
      kind: MedicalRecordKind.ORIGINAL,
      providerName: d.providerName,
      ...(d.procedureType && { procedureType: d.procedureType }),
      ...(d.attendingPhysician && { attendingPhysician: d.attendingPhysician }),
      recordDate: d.recordDate ?? new Date(),
      tags: d.tags ?? [],
      ...(d.appointmentId && {
        attachedAppointmentId: new Types.ObjectId(d.appointmentId.toString()),
      }),
    });
    await this.notifications
      .create(patientId, {
        ...d.notification,
        category: 'documents',
        actionLabel: 'Open',
        actionRoute: '/record/[id]',
        actionParams: { id: record.id },
      })
      .catch((err: unknown) =>
        this.logger.error(
          `Vault notification failed for ${record.id}`,
          err as Error,
        ),
      );
    return record;
  }

  /** Tags a delivered vault record (e.g. "cancelled") without touching the patient's file. */
  async tagVaultRecord(recordId: Types.ObjectId | undefined, tag: string) {
    if (!recordId) return;
    await this.recordModel
      .updateOne({ _id: recordId }, { $addToSet: { tags: tag } })
      .exec();
  }

  // ── Renderers ─────────────────────────────────────────────────────────────

  prescriptionPdf(
    rx: PrescriptionDocument,
    provider: ProviderDocument,
    brand?: DocBrand,
    /** A draft's prescriber pad (signed slips carry their own copy). */
    draftPad?: { qualifications?: string; line?: string },
    sketches?: ConsultationNoteDocument['sketches'],
  ): Buffer {
    const draft = rx.status === PrescriptionStatus.DRAFT;
    const qualifications = rx.doctorQualifications ?? draftPad?.qualifications;
    const padLine = rx.doctorPadLine ?? draftPad?.line;
    const pdf = this.head(
      new PdfBuilder({ title: `Prescription ${rx.rxNumber ?? '(draft)'}` }),
      provider,
      brand,
      {
        label: 'Prescription',
        contactSubtitle: 'Ayuva partner',
        right: rx.rxNumber ?? 'DRAFT',
      },
    );
    if (draft)
      pdf.text('DRAFT — not signed, not valid for dispensing', {
        font: 'bold',
        color: [0.75, 0.2, 0.15],
      });
    if (rx.status === PrescriptionStatus.CANCELLED) {
      pdf.text(
        `CANCELLED on ${fmtDate(rx.cancelledAt)}${rx.cancelReason ? ` — ${rx.cancelReason}` : ''}`,
        {
          font: 'bold',
          color: [0.75, 0.2, 0.15],
        },
      );
    }
    pdf.keyValues(
      [
        ['Patient', rx.patientName],
        ['Date', fmtDate(rx.signedAt ?? rx.createdAt)],
        [
          'Prescriber',
          [rx.doctorName, qualifications, rx.doctorTitle]
            .filter(Boolean)
            .join(', '),
        ],
        ['Registration no.', rx.doctorRegistrationNumber ?? '—'],
      ],
      2,
    );
    if (padLine) pdf.text(padLine, { size: 8.5, color: pdf.colors.muted });
    if (rx.diagnoses?.length)
      pdf.heading('Diagnosis').text(codedDiagnosisLines(rx.diagnoses));
    if (rx.diagnosis) pdf.heading('Clinical notes').text(rx.diagnosis);
    pdf.heading('Rx');
    pdf.table(
      [
        { header: '#', width: 0.05 },
        { header: 'Medicine', width: 0.35 },
        { header: 'Dose & frequency', width: 0.24 },
        { header: 'Duration', width: 0.13 },
        { header: 'Instructions', width: 0.23 },
      ],
      rx.items.map((it, i) => [
        String(i + 1),
        [it.form, it.medicine, it.strength].filter(Boolean).join(' '),
        [it.dose, it.frequency, it.route].filter(Boolean).join(' · '),
        it.duration,
        [
          it.instructions,
          it.quantity ? `Qty ${it.quantity}` : '',
          it.refills ? `Refills ${it.refills}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
      ]),
    );
    if (rx.investigations.length)
      pdf.heading('Investigations advised').text(rx.investigations.join(', '));
    if (rx.advice) pdf.heading('Advice').text(rx.advice);
    if (rx.followUpDate)
      pdf.heading('Follow-up').text(`Review on ${fmtDate(rx.followUpDate)}`);
    if (sketches?.length) {
      pdf.heading('Body sketch');
      pdf.drawings(
        sketches.map((k, i) => {
          const t = SKETCH_TEMPLATES.find((x) => x.id === k.template);
          return {
            caption: k.caption || `${t?.label ?? 'Sketch'} (${i + 1})`,
            paths: [
              ...(t?.lines ?? []).map((l) => ({
                ...l,
                color: OUTLINE,
                width: 1.4,
              })),
              ...k.strokes.map((st) => ({
                points: st.p,
                color: hexRgb(st.c),
                width: st.w,
              })),
            ],
            labels: t?.labels ?? [],
          };
        }),
        SKETCH_W,
        SKETCH_H,
      );
    }
    if (!draft) {
      pdf.signature(
        [
          [rx.doctorName, qualifications].filter(Boolean).join(', '),
          rx.doctorRegistrationNumber
            ? `Reg. ${rx.doctorRegistrationNumber}`
            : 'Registered medical practitioner',
          `Digitally signed ${fmtDateTime(rx.signedAt)}`,
          // Signed through the attested sign-off, which needs an Ayuva-verified registration.
          ...(rx.attestedAt
            ? ['Registration verified by Ayuva · prescriber attested']
            : []),
          `Verification hash ${rx.signatureHash?.slice(0, 16) ?? ''}`,
        ],
        brand?.signature,
      );
    }
    return this.foot(pdf, provider)
      .footer(
        'Issued via Ayuva Partner Portal. Medicines are entered by the prescribing doctor; Ayuva does not recommend treatment.',
      )
      .build();
  }

  visitSummaryPdf(
    note: ConsultationNoteDocument,
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const s = note.sections;
    const pdf = this.head(
      new PdfBuilder({ title: 'Visit summary' }),
      provider,
      brand,
      {
        label: 'Consultation summary',
        right: fmtDate(note.signedAt ?? note.createdAt),
      },
    )
      .keyValues(
        [
          ['Patient', note.patientName],
          ['Doctor', note.authorName],
        ],
        2,
      );
    const vitals = Object.entries(note.vitals ?? {})
      .filter(([, v]) => typeof v === 'string' && v)
      .map(([k, v]) => `${VITAL_LABELS[k] ?? k}: ${v}`);
    const block = (title: string, body?: string) => {
      if (body && body.trim()) pdf.heading(title).text(body);
    };
    block('Reason for visit', s.chiefComplaint);
    block('History', s.history);
    if (vitals.length) pdf.heading('Vitals').text(vitals.join('   ·   '));
    block('Examination', s.examination);
    block("Doctor's assessment", s.assessment);
    if (note.diagnoses?.length)
      pdf.heading('Diagnosis').text(codedDiagnosisLines(note.diagnoses));
    block('Plan', s.plan);
    block('Advice', s.advice);
    block('Follow-up', s.followUp);
    if (note.sketches?.length) {
      pdf.heading('Sketches');
      pdf.drawings(
        note.sketches.map((k, i) => {
          const t = SKETCH_TEMPLATES.find((x) => x.id === k.template);
          return {
            caption: k.caption || `${t?.label ?? 'Sketch'} (${i + 1})`,
            paths: [
              ...(t?.lines ?? []).map((l) => ({
                ...l,
                color: OUTLINE,
                width: 1.4,
              })),
              ...k.strokes.map((st) => ({
                points: st.p,
                color: hexRgb(st.c),
                width: st.w,
              })),
            ],
            labels: t?.labels ?? [],
          };
        }),
        SKETCH_W,
        SKETCH_H,
      );
    }
    pdf.signature([note.authorName, `Signed ${fmtDateTime(note.signedAt)}`]);
    return this.foot(pdf, provider)
      .footer(
        'Written and signed by your doctor. Bring questions to your doctor; Ayuva does not give medical advice.',
      )
      .build();
  }

  labReportPdf(
    order: LabOrderDocument,
    result: LabResultDocument,
    provider: ProviderDocument,
    trendUrl?: string,
    brand?: DocBrand,
    images: ReportImage[] = [],
  ): Buffer {
    const scan = result.imagingReport;
    const written = !!(scan?.findings.trim() || scan?.impression.trim());
    const pdf = this.head(
      new PdfBuilder({
        title: `${written ? 'Imaging' : 'Lab'} report ${order.orderNo}`,
      }),
      provider,
      brand,
      {
        label: written ? 'Imaging report' : 'Laboratory report',
        contactSubtitle: 'Diagnostic report',
        right: order.orderNo,
      },
    )
      .keyValues(
        [
          ['Patient', order.patientName],
          [
            'Collected',
            fmtDateTime(order.sampleCollection?.collectedAt ?? order.createdAt),
          ],
          [
            'Referred by',
            order.referringDoctorName ?? order.referringProviderName ?? 'Self',
          ],
          ['Reported', fmtDateTime(result.releasedAt ?? new Date())],
        ],
        2,
      );
    if (result.status !== 'released')
      pdf.text('PRELIMINARY — not yet released', {
        font: 'bold',
        color: [0.75, 0.2, 0.15],
      });
    if (scan && written) {
      pdf.heading(order.items.map((i) => i.name).join(', '), 11);
      if (scan.indication.trim())
        pdf.heading('Clinical indication', 10).text(scan.indication);
      if (scan.findings.trim()) pdf.heading('Findings', 10).text(scan.findings);
      if (scan.impression.trim())
        pdf
          .heading('Impression', 10)
          .text(scan.impression, { font: 'bold' });
      for (const i of images) pdf.image(i.jpeg, i.caption);
    }
    for (const test of result.tests) {
      // A written scan report replaces the empty result boxes.
      if (written && !test.values.some((v) => v.value?.trim())) continue;
      pdf.heading(test.name, 11);
      const rowColors: (Rgb | null)[] = test.values.map((v) =>
        v.flag.startsWith('critical')
          ? [0.99, 0.88, 0.86]
          : v.flag === 'high' || v.flag === 'low' || v.flag === 'abnormal'
            ? [1, 0.96, 0.88]
            : null,
      );
      pdf.table(
        [
          { header: 'Parameter', width: 0.3 },
          { header: 'Result', width: 0.16, align: 'right' },
          { header: 'Unit', width: 0.14 },
          { header: 'Reference', width: 0.22 },
          { header: 'Flag', width: 0.18 },
        ],
        test.values.map((v) => [
          v.name,
          v.value || '—',
          v.unit ?? '',
          refRange(v),
          FLAG_LABELS[v.flag] ?? '',
        ]),
        { rowColors },
      );
    }
    if (result.comments) pdf.heading('Comments').text(result.comments);
    if (trendUrl)
      pdf
        .heading('Your results over time')
        .text(
          `See graphs of these results alongside your earlier tests here on your phone: ${trendUrl} — you'll be asked a quick question to confirm it's you. The link works for 90 days.`,
        );
    if (result.status === 'released') {
      pdf.signature(
        [
          result.releasedByName ?? 'Authorised signatory',
          ...(result.signerDetails ? [result.signerDetails] : []),
          'Released for patient record',
          fmtDateTime(result.releasedAt),
        ],
        brand?.signature,
      );
    }
    return this.foot(pdf, provider)
      .footer(
        written
          ? 'Interpretation is for your doctor.'
          : 'Reference intervals are those used by the reporting laboratory. Interpretation is for your doctor.',
      )
      .build();
  }

  /** Key images for the patient, each with the radiologist's note in plain words. */
  scanPicturesPdf(
    order: LabOrderDocument,
    images: ReportImage[],
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: 'Your scan in pictures' }),
      provider,
      brand,
      { label: 'Your scan in pictures', right: order.orderNo },
    ).heading(order.items.map((i) => i.name).join(', '), 11);
    for (const i of images) pdf.image(i.jpeg, i.patientNote || i.caption);
    return this.foot(pdf, provider)
      .footer('To help you understand your report. Talk to your doctor about it.')
      .build();
  }

  dischargeSummaryPdf(
    a: AdmissionDocument,
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: `Discharge summary ${a.admissionNo}` }),
      provider,
      brand,
      { label: 'Discharge summary', right: a.admissionNo },
    )
      .keyValues(
        [
          ['Patient', a.patientName],
          ['Department', a.department ?? '—'],
          ['Admitted', fmtDateTime(a.admittedAt)],
          ['Discharged', fmtDateTime(a.dischargedAt)],
          ['Attending doctor', a.attendingName ?? '—'],
          [
            'Discharge type',
            DISCHARGE_LABELS[a.dischargeType ?? 'routine'] ??
              a.dischargeType ??
              '—',
          ],
        ],
        2,
      );
    const outcome = DISCHARGE_NOTICE[a.dischargeType ?? ''];
    if (outcome) {
      pdf.text(outcome.title, {
        size: 12,
        font: 'bold',
        color: [0.75, 0.2, 0.15],
        gapAfter: 4,
      });
      pdf.text(outcome.text, { gapAfter: 8 });
      if (a.dischargeSignedBy)
        pdf.text(`Accepted by: ${a.dischargeSignedBy}`, { gapAfter: 8 });
    }
    if (a.reason) pdf.heading('Reason for admission').text(a.reason);
    if (a.transfers.length) {
      pdf.heading('Ward transfers').table(
        [
          { header: 'When', width: 0.28 },
          { header: 'From', width: 0.26 },
          { header: 'To', width: 0.26 },
          { header: 'Reason', width: 0.2 },
        ],
        a.transfers.map((t) => [
          fmtDateTime(t.at),
          `${t.fromWardName} / ${t.fromBedLabel}`,
          `${t.toWardName} / ${t.toBedLabel}`,
          t.reason ?? '',
        ]),
      );
    }
    if (a.dischargeNote) pdf.heading('Discharge notes').text(a.dischargeNote);
    if (a.homeMedicines?.length)
      pdf.heading('Medicines to take at home').table(
        [
          { header: 'Medicine', width: 0.34 },
          { header: 'Dose', width: 0.14 },
          { header: 'When', width: 0.18 },
          { header: 'For', width: 0.12 },
          { header: 'Instructions', width: 0.22 },
        ],
        a.homeMedicines.map((m) => [
          m.name,
          m.dosage,
          m.frequency,
          m.duration,
          m.instructions ?? '',
        ]),
      );
    pdf.signature([
      a.attendingName ?? provider.name,
      `Discharged ${fmtDate(a.dischargedAt)}`,
    ]);
    return this.foot(pdf, provider)
      .footer('Issued by the treating hospital via Ayuva Partner Portal.')
      .build();
  }

  /** The signed form as it was shown, with who signed, how and when. */
  consentPdf(
    c: ConsentDocument,
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: c.title }),
      provider,
      brand,
      { label: 'Consent form', right: c.admissionNo },
    )
      .keyValues(
        [
          ['Patient', c.patientName],
          ['Admission', c.admissionNo],
          ...(c.procedure
            ? ([['Procedure', c.procedure]] as [string, string][])
            : []),
          ['Asked by', c.requestedByName],
        ],
        2,
      )
      .heading(c.title);
    for (const p of c.paragraphs) pdf.text(p, { gapAfter: 8 });
    if (c.status === 'withdrawn')
      pdf.text(`WITHDRAWN on ${fmtDateTime(c.decidedAt)}`, {
        font: 'bold',
        color: [0.75, 0.2, 0.15],
      });
    pdf.signature(
      [
        `${c.signerName ?? ''}${c.relationship && c.relationship !== 'self' ? ` (${c.relationship} of the patient)` : ''}`,
        c.method === 'app'
          ? 'Signed in the patient’s Ayuva app'
          : 'Signed on the ward tablet',
        ...(c.status === 'signed' ? [fmtDateTime(c.decidedAt)] : []),
        ...(c.witnessName ? [`Witness: ${c.witnessName}`] : []),
      ],
      brand?.signature,
    );
    return this.foot(pdf, provider)
      .footer('Issued by the treating hospital via Ayuva Partner Portal.')
      .build();
  }

  /** A desk receipt, with anything given back on it. */
  receiptPdf(
    p: BillPaymentDocument,
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const rs = (n = 0) => `Rs. ${n.toFixed(2)}`;
    const how = (m: string) =>
      m === 'upi'
        ? 'UPI'
        : m === 'ayuva_care_pay'
          ? 'AYUVA Care Pay'
          : m.replace('_', ' ').replace(/^./, (c) => c.toUpperCase());
    const docRef = p.invoiceNo ? `${p.invoiceNo} / ${p.receiptNo}` : p.receiptNo;
    const pdf = this.head(
      new PdfBuilder({ title: `Receipt ${docRef}` }),
      provider,
      brand,
      { label: p.refunds?.length ? 'Refund voucher' : 'Receipt', right: docRef },
    ).keyValues(
      [
        ['Patient', p.patientName],
        ['Date', fmtDateTime(p.receivedAt)],
        ['For', p.description ?? 'Consultation / Hospital bill'],
        ['Received by', p.recordedByName ?? '—'],
      ],
      2,
    );
    if (p.voidedAt)
      pdf.text(`VOID since ${fmtDateTime(p.voidedAt)}: ${p.voidReason ?? ''}`, {
        font: 'bold',
        color: [0.75, 0.2, 0.15],
      });
    pdf.heading('Paid').table(
      [
        { header: 'Method', width: 0.3 },
        { header: 'Reference', width: 0.45 },
        { header: 'Amount', width: 0.25, align: 'right' },
      ],
      p.parts.map((x) => [how(x.method), x.reference ?? '', rs(x.amount)]),
    );
    if (p.refunds?.length)
      pdf.heading('Refunded').table(
        [
          { header: 'Refund no.', width: 0.24 },
          { header: 'Date', width: 0.24 },
          { header: 'Method', width: 0.14 },
          { header: 'Reason', width: 0.2 },
          { header: 'Amount', width: 0.18, align: 'right' },
        ],
        p.refunds.map((r) => [
          r.refundNo,
          fmtDateTime(r.at),
          how(r.method),
          r.reason,
          rs(r.amount),
        ]),
      );
    pdf.keyValues(
      [
        ['Total paid', rs(p.total)],
        ...((p.refunded
          ? [
              ['Refunded', rs(p.refunded)],
              ['Kept', rs(p.total - p.refunded)],
            ]
          : []) as [string, string][]),
      ],
      3,
    );
    return this.foot(pdf, provider)
      .footer('Issued via Ayuva Partner Portal.')
      .build();
  }

  /** An online AYUVA payment receipt or refund voucher. */
  onlineReceiptPdf(
    tx: TransactionDocument,
    patientName: string,
    receiptNo: string,
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const rs = (n = 0) => `Rs. ${n.toFixed(2)}`;
    const refunded = tx.refundAmount ?? 0;
    const pdf = this.head(
      new PdfBuilder({ title: `${refunded ? 'Refund voucher' : 'Receipt'} ${receiptNo}` }),
      provider,
      brand,
      { label: refunded ? 'Refund voucher' : 'Receipt', right: receiptNo },
    ).keyValues(
      [
        ['Patient', patientName],
        ['Date', fmtDateTime(tx.paidAt ?? tx.createdAt)],
        ['Method', (tx.paymentMethod ?? 'Online').toUpperCase()],
        ['Status', tx.status.replace(/_/g, ' ')],
      ],
      2,
    );
    if (refunded > 0) {
      const meta = (tx.metadata ?? {}) as Record<string, string>;
      pdf.heading('Refund details').table(
        [
          { header: 'Refund no.', width: 0.25 },
          { header: 'Date', width: 0.25 },
          { header: 'Destination', width: 0.16 },
          { header: 'Reason', width: 0.18 },
          { header: 'Amount', width: 0.16, align: 'right' },
        ],
        [
          [
            meta.refundNo ?? `RFD-${receiptNo}`,
            fmtDateTime(tx.refundedAt ?? new Date()),
            meta.refundDestination === 'wallet' ? 'AYUVA Wallet' : 'Original source',
            tx.refundReason ?? '—',
            rs(refunded),
          ],
        ],
      );
    }
    pdf.keyValues(
      [
        ['Total paid', rs(tx.amount)],
        ...(refunded > 0
          ? ([
              ['Refunded', rs(refunded)],
              ['Kept', rs(Math.max(0, tx.amount - refunded))],
            ] as [string, string][])
          : []),
      ],
      3,
    );
    return this.foot(pdf, provider)
      .footer('Issued via Ayuva Partner Portal.')
      .build();
  }

  /** One verified result from the hospital's own lab. */
  sampleReportPdf(
    s: LisSampleDocument,
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: `Lab report ${s.accessionNo}` }),
      provider,
      brand,
      { label: 'Laboratory report', right: s.accessionNo },
    )
      .keyValues(
        [
          ['Patient', s.patientName],
          ['Requested by', s.requestedBy?.name ?? '—'],
          ['Collected', fmtDateTime(s.collectedAt)],
          ['Verified', fmtDateTime(s.verifiedAt)],
        ],
        2,
      )
      .heading(s.tests.join(', '), 11);
    for (const e of s.entries)
      if (e.kind === 'final' || e.kind === 'addendum')
        pdf.text(e.kind === 'addendum' ? `Addendum: ${e.text}` : e.text);
    pdf.signature([
      s.verifiedBy?.name ?? 'Authorised signatory',
      `Verified ${fmtDateTime(s.verifiedAt)}`,
    ]);
    return this.foot(pdf, provider)
      .footer('Interpretation is for your doctor.')
      .build();
  }

  /** The ward on paper, for the nurses taking over. */
  handoverPdf(
    ward: string,
    rows: string[][],
    by: string,
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: `Handover ${ward}` }),
      provider,
      brand,
      { label: `Shift handover, ${ward}`, right: fmtDateTime(new Date()) },
    )
      .table(
        [
          { header: 'Bed', width: 0.09 },
          { header: 'Patient', width: 0.21 },
          { header: 'Allergies and diet', width: 0.19 },
          { header: 'Last readings', width: 0.2 },
          { header: 'Handover', width: 0.31 },
        ],
        rows,
      )
      .signature(['Handed over by'])
      .signature(['Taken over by']);
    return this.foot(pdf, provider)
      .footer(`Printed by ${by}. Destroy after the shift.`)
      .build();
  }

  /** Every verified lab report of a hospital stay, for the patient. */
  stayReportsPdf(
    a: AdmissionDocument,
    samples: LisSampleDocument[],
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: `Lab reports ${a.admissionNo}` }),
      provider,
      brand,
      { label: 'Lab reports', right: a.admissionNo },
    ).keyValues(
      [
        ['Patient', a.patientName],
        ['Reports', String(samples.length)],
        ['Admitted', fmtDateTime(a.admittedAt)],
        ['Discharged', fmtDateTime(a.dischargedAt)],
      ],
      2,
    );
    for (const s of samples) {
      pdf.heading(`${s.tests.join(', ')}`, 11);
      pdf.text(
        `${s.accessionNo} · collected ${fmtDateTime(s.collectedAt)} · verified ${fmtDateTime(s.verifiedAt)} by ${s.verifiedBy?.name ?? '—'}`,
        { size: 8.5, color: pdf.colors.muted },
      );
      for (const e of s.entries)
        if (e.kind === 'final' || e.kind === 'addendum')
          pdf.text(e.kind === 'addendum' ? `Addendum: ${e.text}` : e.text);
    }
    return this.foot(pdf, provider)
      .footer('Interpretation is for your doctor.')
      .build();
  }

  /** A certificate in the prescriber's own name, signed like the prescription it goes with. */
  certificatePdf(
    rx: PrescriptionDocument,
    c: {
      kind: 'sick' | 'fitness';
      from: Date;
      to: Date;
      days: number;
      age: number | null;
    },
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const who = `${rx.patientName}${c.age ? `, aged ${c.age},` : ''}`;
    const condition =
      rx.diagnoses?.map((d) => d.display).join(', ') || rx.diagnosis;
    const pdf = this.head(
      new PdfBuilder({ title: 'Medical certificate' }),
      provider,
      brand,
      {
        label:
          c.kind === 'fitness' ? 'Certificate of fitness' : 'Medical certificate',
        right: fmtDate(rx.signedAt),
      },
    );
    pdf.text(
      c.kind === 'fitness'
        ? `This is to certify that I examined ${who} on ${fmtDate(rx.signedAt)}, and that they are fit to resume their normal duties from ${fmtDate(c.from)}.`
        : `This is to certify that I examined ${who} on ${fmtDate(rx.signedAt)}. They are being treated for ${condition} and need rest for ${c.days} day${c.days === 1 ? '' : 's'}, from ${fmtDate(c.from)} to ${fmtDate(c.to)}.`,
      { size: 11, gapAfter: 20 },
    );
    pdf.signature(
      [
        [rx.doctorName, rx.doctorQualifications].filter(Boolean).join(', '),
        `Reg. ${rx.doctorRegistrationNumber}`,
        `With prescription ${rx.rxNumber}`,
      ],
      brand?.signature,
    );
    return this.foot(pdf, provider)
      .footer('Issued via Ayuva Partner Portal.')
      .build();
  }

  /** First page of the packet sent to an insurer. */
  claimCoverPdf(
    c: InsuranceClaimDocument,
    enclosed: string[],
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: `Claim ${c.claimNo}` }),
      provider,
      brand,
      { label: 'Insurance claim', right: c.claimNo },
    )
      .keyValues(
        [
          ['Patient', c.patientName],
          ['Insurer', c.payer],
          ['TPA', c.tpaName ?? '—'],
          ['Policy number', c.policyNumber ?? '—'],
          ['Pre-authorisation', c.preAuthId ?? '—'],
          [
            'Claim type',
            c.claimType === 'cashless' ? 'Cashless' : 'Reimbursement',
          ],
          ['Amount claimed', `Rs. ${c.amountClaimed.toFixed(2)}`],
          ['Date', fmtDateTime(new Date())],
        ],
        2,
      )
      .heading('Enclosed');
    enclosed.forEach((name, i) => pdf.text(`${i + 1}. ${name}`));
    return this.foot(pdf, provider)
      .footer('Confidential. For the insurer only.')
      .build();
  }

  /** Signed consultation notes and ward rounds, oldest first. */
  doctorNotesPdf(
    patientName: string,
    notes: ConsultationNoteDocument[],
    rounds: CaseEntryDocument[],
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: 'Doctors’ notes' }),
      provider,
      brand,
      { label: 'Doctors’ notes', right: patientName },
    );
    const rows = [
      ...notes.map((n) => ({
        at: n.signedAt!,
        by: n.authorName,
        text: [
          n.diagnoses.length &&
            `Diagnosis: ${n.diagnoses.map((x) => `${x.display} (${x.icd11})`).join(', ')}`,
          n.sections.chiefComplaint && `Complaint: ${n.sections.chiefComplaint}`,
          n.sections.assessment && `Assessment: ${n.sections.assessment}`,
          n.sections.plan && `Plan: ${n.sections.plan}`,
        ]
          .filter(Boolean)
          .join('\n'),
      })),
      ...rounds.map((e) => ({
        at: e.at,
        by: e.byName,
        text: [e.title, e.text].filter(Boolean).join('\n'),
      })),
    ].sort((x, y) => x.at.getTime() - y.at.getTime());
    for (const r of rows) {
      pdf.text(`${fmtDateTime(r.at)} · ${r.by}`, {
        size: 8.5,
        font: 'bold',
        gapAfter: 2,
      });
      pdf.text(r.text, { gapAfter: 8 });
    }
    return this.foot(pdf, provider)
      .footer('Confidential medical record.')
      .build();
  }

  /** A pharmacy hand-over as an itemised bill. MRP includes GST. */
  pharmacyBillPdf(
    d: DispenseDocument,
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const rs = (n = 0) => `Rs. ${n.toFixed(2)}`;
    const lines = d.lines.filter((l) => l.quantity > 0);
    const back = lines.reduce(
      (n, l) => n + ((l.total ?? 0) * (l.returned ?? 0)) / l.quantity,
      0,
    );
    const pdf = this.head(
      new PdfBuilder({ title: `Pharmacy bill ${d.dispenseNo}` }),
      provider,
      brand,
      { label: 'Pharmacy bill', right: d.dispenseNo },
    )
      .keyValues(
        [
          ['Patient', d.patientName],
          ['Prescription', d.rxNumber],
          ['Date', fmtDateTime(d.createdAt)],
          [
            'Paid',
            d.billedTo === 'ward'
              ? 'On the ward bill'
              : (d.receiptNo ?? 'Not billed'),
          ],
        ],
        2,
      )
      .heading('Medicines')
      .table(
        [
          { header: 'Medicine', width: 0.34 },
          { header: 'Batch', width: 0.18 },
          { header: 'Expiry', width: 0.12 },
          { header: 'Qty', width: 0.1, align: 'right' },
          { header: 'GST', width: 0.1, align: 'right' },
          { header: 'Amount', width: 0.16, align: 'right' },
        ],
        lines.map((l) => [
          l.itemName ?? l.medicine,
          l.batches.map((b) => b.batchNo).join(', '),
          l.batches
            .map((b) => (b.expiryDate ? b.expiryDate.toISOString().slice(0, 7) : '—'))
            .join(', '),
          String(l.quantity),
          `${l.taxPct ?? 0}%`,
          rs(l.total),
        ]),
      )
      .keyValues(
        [
          ['GST included', rs(lines.reduce((n, l) => n + (l.tax ?? 0), 0))],
          ['Total', rs(d.amount)],
          ...(back > 0
            ? ([
                ['Returned', rs(back)],
                ['Net', rs(d.amount - back)],
              ] as [string, string][])
            : []),
        ],
        2,
      );
    return this.foot(pdf, provider)
      .footer('Issued by the hospital pharmacy via Ayuva Partner Portal.')
      .build();
  }

  /** A diagnostic order as an itemised bill, with the slip for the collection counter. */
  labSlipPdf(
    o: LabOrderDocument,
    qr: { size: number; data: ArrayLike<number> },
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const rs = (n = 0) => `Rs. ${n.toFixed(2)}`;
    const paid = o.payment?.status === 'paid';
    const methodMap: Record<string, string> = {
      upi: 'UPI',
      ayuva_care_pay: 'AYUVA Care Pay',
    };
    const method =
      methodMap[o.payment?.method ?? ''] ?? o.payment?.method;
    const subtotal = o.subtotal || o.items.reduce((s, i) => s + i.price, 0);
    const pdf = this.head(
      new PdfBuilder({ title: `Bill ${o.orderNo}` }),
      provider,
      brand,
      {
        label: paid ? 'Tax Receipt' : 'Bill',
        right: o.payment?.receiptNo ?? o.orderNo,
      },
    )
      .keyValues(
        [
          ['Patient', o.patientName],
          ['Order', o.orderNo],
          ['Date', fmtDateTime(o.payment?.paidAt ?? o.createdAt)],
          [
            'Payment',
            paid
              ? `Paid${method ? `, ${method}` : ''}`
              : o.payment?.status === 'waived'
                ? 'No charge'
                : 'To be paid',
          ],
        ],
        2,
      )
      .heading('Tests')
      .table(
        [
          { header: 'Test', width: 0.6 },
          { header: 'Code', width: 0.2 },
          { header: 'Amount', width: 0.2, align: 'right' },
        ],
        o.items.map((i) => [i.name, i.code, rs(i.price)]),
      )
      .keyValues(
        [
          ['Subtotal', rs(subtotal)],
          ...((o.discountAmount ?? 0) > 0
            ? ([['Discount', `-${rs(o.discountAmount)}`]] as [string, string][])
            : []),
          ...((o.gstAmount ?? 0) > 0
            ? ([[`GST (${o.gstPct ?? 0}%)`, rs(o.gstAmount)]] as [string, string][])
            : []),
          ['Total', rs(o.total)],
        ],
        2,
      )
      .space(14)
      .hr()
      .space(10)
      .qr(qr, [
        o.orderNo,
        o.patientName,
        'Show this at the collection counter.',
        ...(o.dueAt ? [`Report expected by ${fmtDateTime(o.dueAt)}`] : []),
      ]);
    return this.foot(pdf, provider)
      .footer('Issued via Ayuva Partner Portal.')
      .build();
  }

  /** The Schedule H1 and X register, one row per medicine handed over. */
  controlledRegisterPdf(
    rows: {
      at: string;
      rxNumber: string;
      medicine: string;
      schedule: string;
      batches: string;
      quantity: number;
      patientName: string;
      patientIdSeen: string;
      doctorName: string;
      doctorRegistration: string;
      byName: string;
    }[],
    period: string,
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: 'Controlled drugs register' }),
      provider,
      brand,
      { label: 'Controlled drugs register', right: period },
    );
    if (!rows.length) pdf.text('Nothing dispensed in this period.');
    else
      pdf.table(
        [
          { header: 'Date', width: 0.14 },
          { header: 'Medicine, batch', width: 0.24 },
          { header: 'Qty', width: 0.07, align: 'right' },
          { header: 'Patient, ID seen', width: 0.2 },
          { header: 'Doctor, reg. no.', width: 0.2 },
          { header: 'Given by', width: 0.15 },
        ],
        rows.map((r) => [
          fmtDateTime(new Date(r.at)),
          `${r.medicine} (${r.schedule}), ${r.batches}`,
          String(r.quantity),
          `${r.patientName}, ${r.patientIdSeen}`,
          `${r.doctorName}, ${r.doctorRegistration}`,
          r.byName,
        ]),
      );
    return this.foot(pdf, provider)
      .footer('Controlled drugs register.')
      .build();
  }

  /** OPD Token & Walk-In Registration Slip. */
  opdTokenPdf(
    t: {
      tokenNo: number | null;
      hospitalNo: string | null;
      patientName: string;
      doctorName: string | null;
      department: string | null;
      date: string;
      time: string;
      visitType: string;
      fee: number | null;
      paymentStatus: string;
      receiptNo: string | null;
    },
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const tokenStr =
      t.tokenNo != null ? `#${String(t.tokenNo).padStart(2, '0')}` : '—';
    const pdf = this.head(
      new PdfBuilder({ title: `OPD Token ${tokenStr}` }),
      provider,
      brand,
      { label: 'OPD Token & Registration Slip', right: `Token ${tokenStr}` },
    ).keyValues(
      [
        ['Token no.', tokenStr],
        ['Hospital / UHID', t.hospitalNo ?? '—'],
        ['Patient', t.patientName],
        ['Doctor', t.doctorName ?? '—'],
        ['Department', t.department ?? 'OPD'],
        ['Scheduled', `${t.date} ${t.time}`.trim()],
        [
          'Visit type',
          t.visitType === 'follow_up' ? '7-Day Free Follow-Up' : 'New Consultation',
        ],
        [
          'Fee & Payment',
          t.fee === 0
            ? 'Rs. 0 (Free Follow-Up)'
            : `${t.fee != null ? `Rs. ${t.fee}` : '—'} · ${t.paymentStatus}${t.receiptNo ? ` (${t.receiptNo})` : ''}`,
        ],
      ],
      2,
    );
    return this.foot(pdf, provider)
      .footer('Please keep this token slip handy for vitals and consultation.')
      .build();
  }

  /** Daily Operation Theatre surgical schedule list. */
  otListPdf(
    dateLabel: string,
    cases: {
      time: string;
      roomName: string;
      procedure: string;
      patientName: string;
      surgeonName: string;
      anaesthetistName: string;
      status: string;
    }[],
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: `OT Schedule ${dateLabel}` }),
      provider,
      brand,
      { label: 'Daily OT Surgical Schedule', right: dateLabel },
    );
    if (cases.length) {
      pdf.table(
        [
          { header: 'Time', width: 0.11 },
          { header: 'Theatre', width: 0.15 },
          { header: 'Procedure', width: 0.24 },
          { header: 'Patient', width: 0.16 },
          { header: 'Surgeon', width: 0.14 },
          { header: 'Anaesthetist', width: 0.11 },
          { header: 'Status', width: 0.09 },
        ],
        cases.map((c) => [
          c.time,
          c.roomName,
          c.procedure,
          c.patientName,
          c.surgeonName,
          c.anaesthetistName,
          c.status,
        ]),
      );
    } else {
      pdf.text('No surgical cases scheduled for this date.');
    }
    return this.foot(pdf, provider)
      .footer('OT Surgical Schedule · Confidential hospital document.')
      .build();
  }

  /** Pharmacy / Central Supply Stock & Expiry Ledger. */
  stockLedgerPdf(
    storeTitle: string,
    rows: {
      name: string;
      batchNo: string;
      expiry: string;
      state: string;
      quantity: number;
      unit: string;
      mrp: string;
    }[],
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: `${storeTitle} Stock & Expiry Ledger` }),
      provider,
      brand,
      { label: `${storeTitle} Stock & Expiry Ledger`, right: fmtDate(new Date()) },
    );
    if (rows.length) {
      pdf.table(
        [
          { header: 'Item', width: 0.28 },
          { header: 'Batch', width: 0.16 },
          { header: 'Expiry', width: 0.12 },
          { header: 'Status', width: 0.14 },
          { header: 'Qty', width: 0.14, align: 'right' },
          { header: 'MRP', width: 0.16, align: 'right' },
        ],
        rows.map((r) => [
          r.name,
          r.batchNo,
          r.expiry,
          r.state,
          `${r.quantity} ${r.unit}`,
          r.mrp,
        ]),
      );
    } else {
      pdf.text('No stock batches recorded.');
    }
    return this.foot(pdf, provider)
      .footer('Issued via Ayuva Partner Portal.')
      .build();
  }

  /** One outpatient visit on paper: who, vitals, complaint, and the doctor's note once signed. */
  visitFilePdf(
    f: {
      visit: AppointmentDocument;
      patientName: string;
      ageGender: string;
      hospitalNo: string;
      allergies: string;
      vitals: VisitView | null;
      note: ConsultationNoteDocument | null;
    },
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const a = f.visit;
    const pdf = this.head(
      new PdfBuilder({ title: `Visit ${f.patientName}` }),
      provider,
      brand,
      { label: 'Visit file', right: a.tokenNo ? `Token ${a.tokenNo}` : '' },
    ).keyValues(
      [
        ['Patient', f.patientName],
        ['Age / gender', f.ageGender],
        ['Patient no.', f.hospitalNo],
        ['Arrived', fmtDateTime(a.arrivedAt)],
        ['Doctor', a.assignedName ?? '—'],
        ['Department', a.department ?? '—'],
        ['Allergies', f.allergies],
        [
          'Fee',
          a.fee
            ? `Rs. ${a.fee}, ${a.receiptNo ? `paid (${a.receiptNo})` : 'not paid'}`
            : '—',
        ],
      ],
      2,
    );
    const v = f.vitals;
    pdf.heading('Vital signs');
    if (v) {
      const unit = (n: number | null, u: string) =>
        n === null ? '—' : `${n} ${u}`;
      pdf.keyValues(
        [
          [
            'Blood pressure',
            v.systolic ? `${v.systolic}/${v.diastolic} mmHg` : '—',
          ],
          ['Pulse', unit(v.pulse, 'bpm')],
          ['SpO2', unit(v.spo2, '%')],
          ['Temperature', unit(v.tempC, '°C')],
          ['Height', unit(v.heightCm, 'cm')],
          ['Weight', unit(v.weightKg, 'kg')],
          ['BMI', v.bmi === null ? '—' : String(v.bmi)],
          ['Blood sugar (random)', unit(v.sugar, 'mg/dL')],
        ],
        2,
      );
      pdf.text(`Taken by ${v.byName}, ${fmtDateTime(new Date(v.at))}`, {
        size: 8.5,
        color: pdf.colors.muted,
      });
      if (v.complaint) pdf.heading('Complaint').text(v.complaint);
    } else pdf.text('Not taken yet.', { color: pdf.colors.muted });
    const s = f.note?.sections;
    if (s)
      for (const [title, text] of [
        ['History', s.history],
        ['Examination', s.examination],
        ['Assessment', s.assessment],
        ['Plan', s.plan],
        ['Advice', s.advice],
      ])
        if (text) pdf.heading(title).text(text);
    return this.foot(pdf, provider)
      .footer('Confidential medical record.')
      .build();
  }

  /** The complete inpatient file: vitals, notes, medicines, lab reports and procedures, in order. */
  caseFilePdf(
    a: AdmissionDocument,
    f: CaseFile,
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: `Case file ${a.admissionNo}` }),
      provider,
      brand,
      { label: 'Inpatient case file', right: a.admissionNo },
    ).keyValues(
      [
        ['Patient', a.patientName],
        [
          'Age / gender',
          [
            a.age && `${a.age} y`,
            a.gender && a.gender[0].toUpperCase() + a.gender.slice(1),
          ]
            .filter(Boolean)
            .join(' · ') || '—',
        ],
        ['Ward / bed', `${a.wardName} / ${a.bedLabel}`],
        ['Attending doctor', a.attendingName ?? '—'],
        ['Admitted', fmtDateTime(a.admittedAt)],
        [
          'Discharged',
          a.dischargedAt ? fmtDateTime(a.dischargedAt) : 'Still admitted',
        ],
        ['Allergies', f.allergies?.join(', ') || 'None recorded'],
        ...(a.mlcDetails
          ? ([['Medico-legal case', a.mlcDetails]] as [string, string][])
          : []),
      ],
      2,
    );
    if (a.reason) pdf.heading('Reason for admission').text(a.reason);

    const at = (iso: string) => fmtDateTime(new Date(iso));
    pdf.heading('Vital signs');
    if (f.vitals?.length)
      pdf.table(
        [
          { header: 'Time', width: 0.28 },
          { header: 'BP', width: 0.13 },
          { header: 'Pulse', width: 0.1, align: 'right' },
          { header: 'SpO2', width: 0.1, align: 'right' },
          { header: 'Temp', width: 0.11, align: 'right' },
          { header: 'Resp.', width: 0.1, align: 'right' },
          { header: 'Recorded by', width: 0.18 },
        ],
        [...f.vitals]
          .reverse()
          .map((v) => [
            at(v.at),
            v.systolic ? `${v.systolic}/${v.diastolic ?? '–'}` : '',
            v.hr === null ? '' : String(Math.round(v.hr)),
            v.spo2 === null ? '' : `${Math.round(v.spo2)}%`,
            v.tempC === null ? '' : `${v.tempC} °C`,
            v.rr === null ? '' : String(Math.round(v.rr)),
            v.byName ?? 'Monitor',
          ]),
      );
    else pdf.text('None recorded.', { color: pdf.colors.muted });

    const notes = [
      ...(f.entries ?? []).map((e) => ({
        at: e.at,
        who: e.byName,
        what: ENTRY_LABELS[e.kind] ?? e.kind,
        text: [
          e.title,
          e.toName && `To ${e.toName}`,
          e.text,
          e.struck && `[Struck out by ${e.struck.byName}: ${e.struck.reason}]`,
        ]
          .filter(Boolean)
          .join('\n'),
      })),
      ...(f.notes ?? []).map((n) => ({
        at: n.at,
        who: n.authorName,
        what: 'Consultation',
        text: [n.complaint, n.assessment, n.plan].filter(Boolean).join('\n'),
      })),
    ].sort((x, y) => x.at.localeCompare(y.at));
    pdf.heading('Rounds, notes, handovers and procedures');
    if (!notes.length) pdf.text('None recorded.', { color: pdf.colors.muted });
    for (const n of notes) {
      pdf.text(`${at(n.at)} · ${n.what} · ${n.who}`, {
        size: 8.5,
        font: 'bold',
        gapAfter: 2,
      });
      pdf.text(n.text, { gapAfter: 8 });
    }
    if (f.theatre?.length)
      pdf.heading('Operations').table(
        [
          { header: 'When', width: 0.26 },
          { header: 'Operation', width: 0.34 },
          { header: 'Findings', width: 0.4 },
        ],
        f.theatre.map((c) => [
          at(c.at),
          c.procedureDone ?? c.procedure,
          c.findings ?? '',
        ]),
      );

    pdf.heading('Medicines and consumables issued');
    if (f.medicines?.issued.length)
      pdf.table(
        [
          { header: 'When', width: 0.24 },
          { header: 'Item', width: 0.3 },
          { header: 'Dose', width: 0.16 },
          { header: 'Batch', width: 0.16 },
          { header: 'Qty', width: 0.14, align: 'right' },
        ],
        [...f.medicines.issued].reverse().map((m) => [
          at(m.at),
          m.name,
          m.dose,
          m.batches.map((b) => b.batchNo).join(', '),
          [m.quantity, m.unit].filter(Boolean).join(' '),
        ]),
      );
    else pdf.text('None issued.', { color: pdf.colors.muted });
    if (f.medicines?.given.length)
      pdf.heading('Given on the ward').table(
        [
          { header: 'When', width: 0.24 },
          { header: 'Item', width: 0.28 },
          { header: 'Dose / route', width: 0.16 },
          { header: 'Batch', width: 0.12 },
          { header: 'Result', width: 0.2 },
        ],
        [...f.medicines.given].reverse().map((m) => [
          at(m.at),
          m.name,
          [m.dose, m.route].filter(Boolean).join(' · '),
          m.batchNo ?? '',
          `${m.outcome === 'given' ? [m.quantity, m.unit].filter(Boolean).join(' ') : `${m.outcome}: ${m.reason ?? ''}`} · ${m.byName}`,
        ]),
      );

    pdf.heading('Lab reports');
    if (!f.labs?.length) pdf.text('None.', { color: pdf.colors.muted });
    for (const s of f.labs ?? []) {
      pdf.text(
        `${s.tests.join(', ')} · ${s.accessionNo} · ${s.verifiedAt ? `verified ${at(s.verifiedAt)}` : 'not verified yet'}`,
        { size: 8.5, font: 'bold', gapAfter: 2 },
      );
      for (const r of s.results)
        pdf.text(r.kind === 'addendum' ? `Addendum: ${r.text}` : r.text, {
          gapAfter: 8,
        });
    }
    return this.foot(pdf, provider)
      .footer(`Case file ${a.admissionNo}. Confidential medical record.`)
      .build();
  }

  /**
   * Itemised bill for an admission: everything charged, the tax on it, the
   * desk receipts against it and the balance. "Interim" while admitted.
   */
  admissionBillPdf(
    a: AdmissionDocument,
    provider: ProviderDocument,
    brand: DocBrand | undefined,
    bill: {
      hospitalNo: string | null;
      lines: {
        givenAt: Date;
        name: string;
        category: string;
        quantity: number;
        unit: string;
        unitPrice: number;
        taxPct: number;
        total: number;
      }[];
      subtotal: number;
      tax: number;
      total: number;
      payments: { receiptNo: string; receivedAt: Date; methods: string; total: number }[];
      paid: number;
      balance: number;
      insurerDue?: number;
      patientDue?: number;
      approvedInsurance?: number;
      unapprovedInsurance?: number;
    },
  ): Buffer {
    const final = !!a.dischargedAt;
    const rs = (n: number) =>
      `Rs. ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const pdf = this.head(
      new PdfBuilder({ title: `Bill ${a.admissionNo}` }),
      provider,
      brand,
      { label: final ? 'Final bill' : 'Interim bill', right: a.admissionNo },
    ).keyValues(
      [
        ['Patient', a.patientName],
        ['Hospital no.', bill.hospitalNo ?? '—'],
        ['Admitted', fmtDateTime(a.admittedAt)],
        ['Discharged', final ? fmtDateTime(a.dischargedAt) : 'Still admitted'],
        ['Ward / bed', `${a.wardName} / ${a.bedLabel}`],
        ['Attending doctor', a.attendingName ?? '—'],
      ],
      2,
    );
    pdf.heading('Services, medicines and products');
    if (bill.lines.length)
      pdf.table(
        [
          { header: 'Date', width: 0.16 },
          { header: 'Item', width: 0.34 },
          { header: 'Qty', width: 0.1, align: 'right' },
          { header: 'Rate', width: 0.14, align: 'right' },
          { header: 'GST', width: 0.08, align: 'right' },
          { header: 'Amount', width: 0.18, align: 'right' },
        ],
        bill.lines.map((l) => [
          fmtDate(l.givenAt),
          l.name,
          qtyWithUnit(l.quantity, l.unit),
          rs(l.unitPrice),
          `${l.taxPct}%`,
          rs(l.total),
        ]),
      );
    else pdf.text('Nothing charged yet.', { color: pdf.colors.muted });
    pdf.keyValues(
      [
        ['Subtotal', rs(bill.subtotal)],
        ['GST', rs(bill.tax)],
        ['Total', rs(bill.total)],
        ['Paid / Advance deposit', rs(bill.paid)],
        ...((bill.approvedInsurance ?? 0) > 0
          ? ([['Approved insurance', rs(bill.approvedInsurance ?? 0)]] as [string, string][])
          : []),
        ...((bill.insurerDue ?? 0) > 0
          ? ([['Insurer balance due', rs(bill.insurerDue ?? 0)]] as [string, string][])
          : []),
        ...((bill.unapprovedInsurance ?? 0) > 0
          ? ([['Unapproved / non-payable', rs(bill.unapprovedInsurance ?? 0)]] as [string, string][])
          : []),
        bill.balance < 0
          ? ['In credit', rs(-bill.balance)]
          : [
              bill.insurerDue ? 'Patient net balance / co-pay due' : 'Balance due',
              rs(bill.insurerDue ? (bill.patientDue ?? bill.balance) : bill.balance),
            ],
      ],
      1,
    );
    if (bill.payments.length) {
      pdf.heading('Payments received');
      pdf.table(
        [
          { header: 'Receipt', width: 0.28 },
          { header: 'Date', width: 0.22 },
          { header: 'Method', width: 0.3 },
          { header: 'Amount', width: 0.2, align: 'right' },
        ],
        bill.payments.map((p) => [p.receiptNo, fmtDate(p.receivedAt), p.methods.replace('upi', 'UPI'), rs(p.total)]),
      );
    }
    return this.foot(pdf, provider)
      .footer('Issued by the treating hospital via Ayuva Partner Portal.')
      .build();
  }

  referralLetterPdf(
    r: ReferralDocument,
    provider: ProviderDocument,
    brand?: DocBrand,
  ): Buffer {
    const pdf = this.head(
      new PdfBuilder({ title: `Referral ${r.referralNo}` }),
      provider,
      brand,
      { label: 'Referral letter', right: r.referralNo },
    )
      .keyValues(
        [
          ['Patient', r.patientName],
          ['Date', fmtDate(r.createdAt)],
          ['Referred to', r.toName],
          ['Priority', r.priority.toUpperCase()],
          ['Referral type', r.type.replace('_', ' ')],
          ['Department', r.department ?? '—'],
        ],
        2,
      )
      .heading('Reason for referral')
      .text(r.reason);
    if (r.clinicalSummary)
      pdf.heading('Clinical summary').text(r.clinicalSummary);
    if (r.requestedTests.length)
      pdf.heading('Tests requested').text(r.requestedTests.join(', '));
    pdf.signature([r.fromName, provider.name, fmtDate(r.createdAt)]);
    return this.foot(pdf, provider)
      .footer(
        'Records are shared only with the patient’s consent through their Ayuva Medical Vault.',
      )
      .build();
  }

  /** A made-up lab report so a provider can see their letterhead before real documents carry it. */
  letterheadSamplePdf(provider: ProviderDocument, brand?: DocBrand): Buffer {
    const now = new Date();
    const order = {
      orderNo: 'LAB-SAMPLE',
      patientName: 'Sample Patient',
      createdAt: now,
      sampleCollection: { collectedAt: now },
      referringDoctorName: 'Dr. Sample Referrer',
    } as unknown as LabOrderDocument;
    const result = {
      status: 'released',
      releasedAt: now,
      releasedByName: 'Authorised signatory',
      comments: 'This is a sample to preview your letterhead. No real patient data.',
      tests: [
        {
          name: 'Complete Blood Count',
          values: [
            { name: 'Haemoglobin', value: '13.8', unit: 'g/dL', refLow: 12, refHigh: 16, flag: 'normal' },
            { name: 'WBC count', value: '11.9', unit: '10^3/uL', refLow: 4, refHigh: 11, flag: 'high' },
            { name: 'Platelets', value: '250', unit: '10^3/uL', refLow: 150, refHigh: 400, flag: 'normal' },
          ],
        },
      ],
    } as unknown as LabResultDocument;
    return this.labReportPdf(order, result, provider, undefined, brand);
  }

  /**
   * Opens a document with the organisation's own letterhead when it has set
   * one (name, address lines, logo, accent colour); otherwise the Ayuva band.
   */
  private head(
    pdf: PdfBuilder,
    provider: ProviderDocument,
    brand: DocBrand | undefined,
    o: { label: string; right: string; contactSubtitle?: string },
  ): PdfBuilder {
    const lh = provider.letterhead;
    const custom =
      !!brand?.logo ||
      !!(
        lh?.displayName?.trim() ||
        lh?.tagline?.trim() ||
        lh?.addressLine?.trim() ||
        lh?.contactLine?.trim() ||
        lh?.registrationLine?.trim() ||
        lh?.nablNumber?.trim()
      );
    if (!custom) {
      // The Ayuva band: prescriptions and lab reports show the address, the rest name the document.
      const subtitle = o.contactSubtitle
        ? [this.address(provider), provider.phone].filter(Boolean).join(' · ') ||
          o.contactSubtitle
        : o.label;
      return pdf.banner(provider.name, subtitle, o.right);
    }
    pdf.letterhead({
      title: lh?.displayName?.trim() || provider.name,
      lines: [
        lh?.tagline,
        lh?.addressLine?.trim() || this.address(provider),
        lh?.contactLine?.trim() || provider.phone,
        lh?.registrationLine,
        nablLine(lh?.nablNumber),
      ].filter((x): x is string => !!x?.trim()),
      right: o.right,
      ...(brand?.logo && { logo: brand.logo }),
      ...(lh?.accentColor && { accent: hexRgb(lh.accentColor) }),
    });
    return pdf.text(o.label.toUpperCase(), {
      size: 11,
      font: 'bold',
      color: pdf.colors.muted,
      gapAfter: 6,
    });
  }

  /**
   * Every clinical document ends with the same light-grey statement that
   * automated drafts are supportive and a clinician validated what was
   * released (the client's regulatory wording), then the organisation's own
   * footer line.
   */
  private foot(pdf: PdfBuilder, provider: ProviderDocument): PdfBuilder {
    pdf.text(AI_SUPPORT_DISCLAIMER, {
      size: 7.5,
      color: [0.45, 0.47, 0.5],
      lineHeight: 10,
    });
    const note = provider.letterhead?.footerNote?.trim();
    return note ? pdf.footerLine(note) : pdf;
  }

  private address(p: ProviderDocument): string {
    return p.locations?.[0]?.address ?? '';
  }
}

const OUTLINE: Rgb = [0.6, 0.65, 0.68];

/** "3 days", "2 vials", "1 day"; plain "2" for items sold "each". */
function qtyWithUnit(quantity: number, unit: string): string {
  const word = unit?.replace(/^per\s+/i, '').trim();
  if (!word || word === 'each') return String(quantity);
  return `${quantity} ${quantity === 1 || word.endsWith('s') ? word : `${word}s`}`;
}

function hexRgb(hex: string): Rgb {
  const v = /^#?([0-9a-f]{6})$/i.exec(hex)?.[1] ?? '111827';
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255) as Rgb;
}

const VITAL_LABELS: Record<string, string> = {
  bp: 'BP',
  pulse: 'Pulse',
  temperature: 'Temp',
  spo2: 'SpO2',
  respiratoryRate: 'RR',
  weight: 'Weight',
  height: 'Height',
};

/** One line per diagnosis: "Essential hypertension — ICD-11 BA00 · SNOMED CT 59621000". */
function codedDiagnosisLines(
  diagnoses: { icd11: string; snomed: string; display: string }[],
): string {
  return diagnoses
    .map((d) => `${d.display} — ICD-11 ${d.icd11} · SNOMED CT ${d.snomed}`)
    .join('\n');
}

const FLAG_LABELS: Record<string, string> = {
  normal: '',
  none: '',
  low: 'Low',
  high: 'High',
  abnormal: 'Abnormal',
  critical_low: 'Critical low',
  critical_high: 'Critical high',
};

const ENTRY_LABELS: Record<string, string> = {
  round: 'Ward round',
  handover: 'Nurse handover',
  procedure: 'Procedure',
  care: 'Care',
  opinion_request: 'Opinion requested',
  opinion: 'Specialist opinion',
};

/** Printed at the top of summaries that need more than a routine heading. */
const DISCHARGE_NOTICE: Record<string, { title: string; text: string }> = {
  lama: {
    title: 'LEFT AGAINST MEDICAL ADVICE (DAMA / LAMA)',
    text: 'The patient left before treatment was complete, against the advice of the treating doctors. The risks of leaving, including that the condition may get worse, were explained. The patient may return for treatment at any time.',
  },
  referred: {
    title: 'REFERRED OUT TO ANOTHER FACILITY',
    text: 'The patient is being transferred for further care. Please hand this summary to the receiving team.',
  },
};

const DISCHARGE_LABELS: Record<string, string> = {
  routine: 'Routine discharge',
  lama: 'Left against medical advice (DAMA / LAMA)',
  referred: 'Referred out to another facility',
  deceased: 'Deceased',
};

function refRange(v: {
  refLow?: number;
  refHigh?: number;
  refText?: string;
}): string {
  if (v.refText) return v.refText;
  if (v.refLow !== undefined && v.refHigh !== undefined)
    return `${v.refLow} – ${v.refHigh}`;
  if (v.refLow !== undefined) return `> ${v.refLow}`;
  if (v.refHigh !== undefined) return `< ${v.refHigh}`;
  return '';
}
