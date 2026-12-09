import { slotNow } from './clock';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuditLogService } from '../../audit-log/audit-log.service';
import {
  AuditAction,
  AuditLog,
  AuditLogDocument,
} from '../../audit-log/schemas/audit-log.schema';
import { LiveBus } from '../../common/live/live-bus.service';
import { MedicalRecordType } from '../../core/records/schemas/medical-record.schema';
import {
  ConsultationNote,
  ConsultationNoteDocument,
} from '../clinical/schemas/consultation-note.schema';
import {
  Prescription,
  PrescriptionDocument,
  PrescriptionStatus,
} from '../clinical/schemas/prescription.schema';
import { PartnerSafetyService } from '../clinical/partner-safety.service';
import { PatientMedicinesService } from '../clinical/patient-medicines.service';
import { PartnerDocumentsService } from '../documents/partner-documents.service';
import { PartnerNotifierService } from '../notify/partner-notifier.service';
import { PartnerTrigger } from '../notify/partner-triggers';
import type { PartnerActor } from '../rbac/partner-perm.guard';
import { Perm } from '../rbac/partner-permissions';
import {
  MemberStatus,
  PartnerMember,
  PartnerMemberDocument,
} from '../staff/schemas/partner-member.schema';
import {
  AddCaseEntryDto,
  GiveOpinionDto,
  RecordMedicineUseDto,
  RequestOpinionDto,
} from './dto/case-file.dto';
import {
  AdmissionDocument,
  AdmissionStatus,
  HomeMedicine,
  PartnerAdmission,
} from './schemas/admission.schema';
import {
  CaseEntryDocument,
  MedicineUseDocument,
  PartnerCaseEntry,
  PartnerMedicineUse,
} from './schemas/case-file.schema';
import { Dispense, DispenseDocument } from './schemas/dispense.schema';
import {
  LisSample,
  LisSampleDocument,
  LisStatus,
} from './schemas/lis-sample.schema';
import { OtCase, OtCaseDocument } from './schemas/ot.schema';
import { StockMove, StockMoveDocument } from './schemas/stock-move.schema';
import { PartnerVital, VitalDocument } from './schemas/telemetry.schema';

const VIEW_WINDOW_MS = 30 * 60_000;
const HOUR_MS = 3_600_000;

const LABEL: Record<string, string> = {
  round: 'Ward round',
  handover: 'Nurse handover',
  procedure: 'Procedure',
  care: 'Care note',
  opinion_request: 'Opinion request',
  opinion: 'Opinion',
};

/**
 * Inpatient case file: everything recorded during one stay, in one place.
 * Each part follows its own permission, so ward clerks see the stay and the
 * bill while doctors and nurses also see the clinical record. After discharge
 * the file is read-only.
 */
@Injectable()
export class PartnerCaseFileService {
  constructor(
    @InjectModel(PartnerAdmission.name)
    private readonly admissionModel: Model<AdmissionDocument>,
    @InjectModel(PartnerCaseEntry.name)
    private readonly entryModel: Model<CaseEntryDocument>,
    @InjectModel(PartnerMedicineUse.name)
    private readonly useModel: Model<MedicineUseDocument>,
    @InjectModel(PartnerVital.name)
    private readonly vitalModel: Model<VitalDocument>,
    @InjectModel(Dispense.name)
    private readonly dispenseModel: Model<DispenseDocument>,
    @InjectModel(StockMove.name)
    private readonly moveModel: Model<StockMoveDocument>,
    @InjectModel(LisSample.name)
    private readonly lisModel: Model<LisSampleDocument>,
    @InjectModel(OtCase.name) private readonly otModel: Model<OtCaseDocument>,
    @InjectModel(ConsultationNote.name)
    private readonly noteModel: Model<ConsultationNoteDocument>,
    @InjectModel(Prescription.name)
    private readonly rxModel: Model<PrescriptionDocument>,
    @InjectModel(PartnerMember.name)
    private readonly memberModel: Model<PartnerMemberDocument>,
    @InjectModel(AuditLog.name)
    private readonly auditModel: Model<AuditLogDocument>,
    private readonly documents: PartnerDocumentsService,
    private readonly medicines: PatientMedicinesService,
    private readonly safety: PartnerSafetyService,
    private readonly notifier: PartnerNotifierService,
    private readonly audit: AuditLogService,
    private readonly live: LiveBus,
  ) {}

  // ── Reading ───────────────────────────────────────────────────────────────

  async file(actor: PartnerActor, id: string) {
    const a = await this.load(actor, id);
    const can = (p: Perm) => actor.permissions.includes(p);
    const clinical = can(Perm.RECORDS_VIEW);
    if (clinical) await this.logView(actor, a);
    const [allergies, entries, notes, vitals, medicines, labs, theatre] =
      await Promise.all([
        clinical ? this.allergies(actor, a) : null,
        clinical ? this.entries(a) : null,
        clinical ? this.notes(a) : null,
        can(Perm.TELEMETRY_VIEW) ? this.vitals(a) : null,
        clinical ? this.medicinesUsed(a) : null,
        can(Perm.LIS_VIEW) ? this.labs(a) : null,
        can(Perm.OT_VIEW) ? this.theatre(a) : null,
      ]);
    return {
      admissionId: a.id as string,
      readOnly: a.status !== AdmissionStatus.ADMITTED,
      clinical,
      allergies,
      entries,
      notes,
      vitals,
      medicines,
      labs,
      theatre,
      homeMedicines: clinical ? a.homeMedicines : null,
    };
  }

  /** What the patient reacts to: from their record, or what the desk was told about a walk-in. */
  private async allergies(
    actor: PartnerActor,
    a: AdmissionDocument,
  ): Promise<string[]> {
    if (!a.patientId) return a.allergies ? [a.allergies] : [];
    const alerts = await this.safety
      .alerts(actor, a.patientId.toString())
      .catch((err: unknown) => {
        // The patient has since closed their account.
        if (err instanceof NotFoundException) return null;
        throw err;
      });
    if (!alerts) return [];
    const list = [
      ...alerts.recorded.map((r) =>
        r.reaction ? `${r.substance} (${r.reaction})` : r.substance,
      ),
      ...alerts.patientReported,
    ];
    return list.length || !alerts.noKnownAllergies
      ? list
      : ['No known allergies'];
  }

  private async entries(a: AdmissionDocument) {
    const rows = await this.entryModel
      .find({ admissionId: a._id })
      .sort({ at: -1 })
      .limit(1000)
      .exec();
    return rows.map((e) => this.entryView(e));
  }

  /** Signed consultation notes this hospital wrote during the stay, or at the visit it started from. */
  private async notes(a: AdmissionDocument) {
    if (!a.patientId) return [];
    const rows = await this.noteModel
      .find({
        providerId: a.providerId,
        patientId: a.patientId,
        $or: [
          {
            signedAt: {
              $gte: a.admittedAt,
              $lte: a.dischargedAt ?? new Date(),
            },
          },
          ...(a.appointmentId
            ? [{ appointmentId: a.appointmentId, signedAt: { $ne: null } }]
            : []),
        ],
      })
      .sort({ signedAt: -1 })
      .limit(50)
      .exec();
    return rows.map((n) => ({
      id: n.id as string,
      at: n.signedAt!.toISOString(),
      authorName: n.authorName,
      complaint: n.sections.chiefComplaint ?? '',
      assessment: n.sections.assessment ?? '',
      plan: n.sections.plan ?? '',
    }));
  }

  /** Everything charted by hand, plus one monitor reading an hour. */
  private async vitals(a: AdmissionDocument) {
    const rows = await this.vitalModel
      .find({ admissionId: a._id })
      .sort({ at: -1 })
      .limit(5000)
      .lean()
      .exec();
    const hours = new Set<number>();
    return rows
      .filter((r) => {
        if (r.source === 'manual') return true;
        const hour = Math.floor(r.at.getTime() / HOUR_MS);
        if (hours.has(hour)) return false;
        hours.add(hour);
        return true;
      })
      .slice(0, 500)
      .map((r) => ({
        at: r.at.toISOString(),
        hr: r.hr ?? null,
        spo2: r.spo2 ?? null,
        rr: r.rr ?? null,
        systolic: r.systolic ?? null,
        diastolic: r.diastolic ?? null,
        tempC: r.tempC ?? null,
        source: r.source,
        byName: r.byName ?? null,
      }));
  }

  private async medicinesUsed(a: AdmissionDocument) {
    const during = { $gte: a.admittedAt, $lte: a.dischargedAt ?? new Date() };
    const [dispenses, moves, uses] = await Promise.all([
      this.dispenseModel
        .find({
          providerId: a.providerId,
          $or: [
            { admissionId: a._id },
            ...(a.patientId
              ? [{ patientId: a.patientId, createdAt: during }]
              : []),
          ],
        })
        .sort({ createdAt: -1 })
        .exec(),
      this.moveModel
        .find({
          providerId: a.providerId,
          admissionId: a._id,
          delta: { $lt: 0 },
          // Pharmacy dispenses are listed from their own records, with the doctor's dose.
          reason: { $ne: 'dispensed' },
        })
        .sort({ createdAt: -1 })
        .exec(),
      this.useModel.find({ admissionId: a._id }).sort({ at: -1 }).exec(),
    ]);
    const rxIds = dispenses
      .map((d) => d.prescriptionId)
      .filter((id): id is Types.ObjectId => !!id);
    const rx = rxIds.length
      ? await this.rxModel
          .find({ _id: { $in: rxIds } })
          .select('items')
          .exec()
      : [];
    const itemsOf = new Map(rx.map((r) => [r.id as string, r.items]));
    const batch = (batchNo: string, expiry?: Date) => ({
      batchNo,
      expiryDate: expiry?.toISOString() ?? null,
    });
    const fromPharmacy = dispenses.flatMap((d) =>
      d.lines
        .filter((l) => l.quantity > 0)
        .map((l) => {
          const item = d.prescriptionId
            ? itemsOf.get(d.prescriptionId.toString())?.[l.rxIndex]
            : undefined;
          return {
            source: 'pharmacy',
            name: l.itemName ?? l.medicine,
            dose: [item?.strength, item?.dose].filter(Boolean).join(' · '),
            route: item?.route ?? null,
            frequency: item?.frequency ?? null,
            quantity: l.quantity,
            unit: l.unit ?? null,
            batches: l.batches.map((b) => batch(b.batchNo, b.expiryDate)),
            ref: d.rxNumber as string | null,
            at: d.createdAt!.toISOString(),
            byName: d.byName ?? null,
          };
        }),
    );
    const fromStores = moves.map((m) => ({
      source: 'stores',
      name: m.itemName,
      dose: '',
      route: null as string | null,
      frequency: null as string | null,
      quantity: -m.delta,
      unit: null as string | null,
      batches: m.batchNo ? [batch(m.batchNo, m.expiryDate)] : [],
      ref: null as string | null,
      at: m.createdAt!.toISOString(),
      byName: m.byName ?? null,
    }));
    return {
      issued: [...fromPharmacy, ...fromStores].sort((x, y) =>
        y.at.localeCompare(x.at),
      ),
      given: uses.map((u) => ({
        id: u.id as string,
        kind: u.kind,
        name: u.name,
        dose: u.dose ?? null,
        route: u.route ?? null,
        quantity: u.quantity,
        unit: u.unit ?? null,
        batchNo: u.batchNo ?? null,
        outcome: u.outcome,
        reason: u.reason ?? null,
        at: u.at.toISOString(),
        byName: u.byName,
      })),
    };
  }

  private async labs(a: AdmissionDocument) {
    const rows = await this.lisModel
      .find({ providerId: a.providerId, admissionId: a._id })
      .sort({ createdAt: -1 })
      .exec();
    return rows.map((s) => ({
      id: s.id as string,
      accessionNo: s.accessionNo,
      tests: s.tests,
      specimen: s.specimen,
      priority: s.priority,
      status: s.status as string,
      critical: s.critical,
      requestedAt: s.createdAt!.toISOString(),
      verifiedAt: s.verifiedAt?.toISOString() ?? null,
      verifiedByName: s.verifiedBy?.name ?? null,
      // Results appear in the file once a pathologist has verified them.
      results:
        s.status === LisStatus.VERIFIED
          ? s.entries
              .filter((e) => e.kind === 'final' || e.kind === 'addendum')
              .map((e) => ({
                kind: e.kind as string,
                text: e.text,
                critical: e.critical,
              }))
          : [],
    }));
  }

  private async theatre(a: AdmissionDocument) {
    const rows = await this.otModel
      .find({ providerId: a.providerId, admissionId: a._id })
      .sort({ start: -1 })
      .exec();
    return rows.map((c) => ({
      id: c.id as string,
      caseNo: c.caseNo,
      procedure: c.procedure,
      side: c.side,
      roomName: c.roomName,
      at: c.start.toISOString(),
      stage: c.status as string,
      procedureDone: c.postOp?.procedureDone ?? null,
      findings: c.postOp?.findings ?? null,
    }));
  }

  // ── Entries ───────────────────────────────────────────────────────────────

  async addEntry(actor: PartnerActor, id: string, dto: AddCaseEntryDto) {
    const a = await this.loadOpen(actor, id);
    if (
      dto.kind === 'round' &&
      !actor.permissions.includes(Perm.CLINICAL_WRITE)
    )
      throw new ForbiddenException('Ward rounds are written by a doctor');
    if (dto.kind === 'procedure' && !dto.title)
      throw new BadRequestException('Name the procedure');
    const e = await this.entryModel.create({
      ...this.by(actor),
      providerId: a.providerId,
      admissionId: a._id,
      kind: dto.kind,
      title: dto.title || undefined,
      text: dto.text,
      at: this.when(a, dto.at),
    });
    await this.record(actor, a, `${LABEL[dto.kind]} added`);
    return this.entryView(e);
  }

  async strikeEntry(actor: PartnerActor, entryId: string, reason: string) {
    const e = await this.loadEntry(actor, entryId);
    const a = await this.loadOpen(actor, e.admissionId.toString());
    if (e.struckAt)
      throw new ConflictException('This entry is already struck out');
    if (!e.byMemberId?.equals(actor.member._id))
      throw new ForbiddenException(
        'Only the person who wrote an entry can strike it out',
      );
    e.struckAt = new Date();
    e.struckByName = actor.member.fullName;
    e.struckReason = reason;
    await e.save();
    await this.record(actor, a, `${LABEL[e.kind]} struck out`);
    return this.entryView(e);
  }

  /** Asks a colleague to see the patient. Only they are told, with no patient details outside the portal. */
  async requestOpinion(
    actor: PartnerActor,
    id: string,
    dto: RequestOpinionDto,
  ) {
    const a = await this.loadOpen(actor, id);
    const to = await this.memberModel
      .findOne({
        _id: dto.toMemberId,
        providerId: a.providerId,
        status: MemberStatus.ACTIVE,
      })
      .exec();
    if (!to)
      throw new BadRequestException(
        'That doctor is not active in your hospital',
      );
    const e = await this.entryModel.create({
      ...this.by(actor),
      providerId: a.providerId,
      admissionId: a._id,
      kind: 'opinion_request',
      text: dto.question,
      at: new Date(),
      toMemberId: to._id,
      toName: to.fullName,
    });
    await this.notifier.emit(actor.provider._id, {
      trigger: PartnerTrigger.CLINICAL_MENTION,
      title: 'Specialist opinion requested',
      message: `${actor.member.fullName} asks for your opinion on ${a.patientName} (${a.wardName} / ${a.bedLabel}): ${dto.question}`,
      safeMessage: `An opinion is requested on admission ${a.admissionNo}.`,
      route: '/partner/wards',
      params: { admissionId: a.id as string, tab: 'Rounds & notes' },
      memberIds: [to.id as string],
      excludeUserId: actor.userId,
    });
    await this.record(actor, a, `Opinion requested from ${to.fullName}`);
    return this.entryView(e);
  }

  async giveOpinion(
    actor: PartnerActor,
    requestId: string,
    dto: GiveOpinionDto,
  ) {
    const q = await this.loadEntry(actor, requestId);
    if (q.kind !== 'opinion_request')
      throw new BadRequestException('That entry is not an opinion request');
    const a = await this.loadOpen(actor, q.admissionId.toString());
    const e = await this.entryModel.create({
      ...this.by(actor),
      providerId: a.providerId,
      admissionId: a._id,
      kind: 'opinion',
      text: dto.text,
      at: new Date(),
      replyTo: q._id,
    });
    if (q.byMemberId && !q.byMemberId.equals(actor.member._id))
      await this.notifier.emit(actor.provider._id, {
        trigger: PartnerTrigger.CLINICAL_MENTION,
        title: 'Specialist opinion given',
        message: `${actor.member.fullName} answered about ${a.patientName} (${a.wardName} / ${a.bedLabel}).`,
        safeMessage: `An opinion was given on admission ${a.admissionNo}.`,
        route: '/partner/wards',
        params: { admissionId: a.id as string, tab: 'Rounds & notes' },
        memberIds: [q.byMemberId.toString()],
        excludeUserId: actor.userId,
      });
    await this.record(actor, a, 'Opinion given');
    return this.entryView(e);
  }

  async recordUse(actor: PartnerActor, id: string, dto: RecordMedicineUseDto) {
    const a = await this.loadOpen(actor, id);
    if (dto.outcome !== 'given' && !dto.reason)
      throw new BadRequestException('Why was it not given?');
    if (dto.outcome === 'given' && !dto.quantity)
      throw new BadRequestException('Enter how much was used');
    await this.useModel.create({
      ...dto,
      at: this.when(a, dto.at),
      providerId: a.providerId,
      admissionId: a._id,
      byMemberId: actor.member._id,
      byName: actor.member.fullName,
    });
    await this.record(
      actor,
      a,
      dto.outcome === 'given'
        ? `Given: ${dto.name}`
        : `Not given (${dto.outcome}): ${dto.name}`,
    );
    return this.medicinesUsed(a);
  }

  // ── Discharge ─────────────────────────────────────────────────────────────

  /** Medicines on the stay's signed prescriptions, to tick for home. */
  async homeMedicineOptions(actor: PartnerActor, id: string) {
    const a = await this.load(actor, id);
    return (await this.stayRxLines(a)).map(({ key, medicine }) => ({
      key,
      ...medicine,
    }));
  }

  /** The chosen lines, read back from the signed prescriptions (never from the request). */
  async homeMedicines(
    a: AdmissionDocument,
    keys: string[],
  ): Promise<HomeMedicine[]> {
    if (!keys.length) return [];
    const wanted = new Set(keys);
    const lines = (await this.stayRxLines(a)).filter((l) => wanted.has(l.key));
    if (lines.length !== wanted.size)
      throw new BadRequestException(
        'A chosen medicine is no longer on a signed prescription. Check the list again.',
      );
    return lines.map((l) => l.medicine);
  }

  private async stayRxLines(a: AdmissionDocument) {
    if (!a.patientId) return [];
    const list = await this.rxModel
      .find({
        providerId: a.providerId,
        patientId: a.patientId,
        status: PrescriptionStatus.SIGNED,
        signedAt: { $gte: a.admittedAt },
      })
      .sort({ signedAt: -1 })
      .limit(30)
      .exec();
    return list.flatMap((rx) =>
      rx.items.map((it, i) => {
        const medicine: HomeMedicine = {
          name: [it.form, it.medicine, it.strength].filter(Boolean).join(' '),
          dosage: it.dose || it.strength || '',
          frequency: it.frequency,
          duration: it.duration,
          instructions: it.instructions,
          rxNumber: rx.rxNumber,
        };
        return { key: `${rx.id as string}:${i}`, medicine };
      }),
    );
  }

  /** After discharge: home medicines and the stay's verified lab reports go to the patient's app. */
  async sendHome(actor: PartnerActor, a: AdmissionDocument) {
    if (!a.patientId) return { medicines: 0, reports: 0 };
    const medicines = await this.medicines.add(a.patientId, a.homeMedicines);
    const samples = await this.lisModel
      .find({
        providerId: a.providerId,
        admissionId: a._id,
        status: LisStatus.VERIFIED,
      })
      .sort({ verifiedAt: 1 })
      .exec();
    if (samples.length)
      await this.documents.deliverToVault({
        patientId: a.patientId,
        buffer: this.documents.stayReportsPdf(
          a,
          samples,
          actor.provider,
          await this.documents.brand(actor.provider),
        ),
        fileName: `Lab reports ${a.admissionNo} - ${actor.provider.name}.pdf`,
        type: MedicalRecordType.LAB_REPORT,
        providerName: actor.provider.name,
        procedureType: 'Lab reports from your hospital stay',
        recordDate: a.dischargedAt,
        tags: ['hospital-stay'],
        notification: {
          trigger: 'lab_report_available',
          title: 'Lab reports from your stay',
          message: `${actor.provider.name} added the lab reports from your stay to your Medical Vault.`,
          lockScreenText: 'A new document is in your vault',
        },
      });
    return { medicines, reports: samples.length };
  }

  /** The complete A4 case file. */
  async pdf(actor: PartnerActor, id: string) {
    const a = await this.load(actor, id);
    const f = await this.file(actor, id);
    const buffer = this.documents.caseFilePdf(
      a,
      f,
      actor.provider,
      await this.documents.brand(actor.provider),
    );
    await this.record(actor, a, 'Case file printed');
    return { buffer, fileName: `Case file ${a.admissionNo}.pdf` };
  }

  /** One ward's patients on paper for the next shift. */
  async handover(actor: PartnerActor, wardId: string) {
    const stays = Types.ObjectId.isValid(wardId)
      ? await this.admissionModel
          .find({
            providerId: actor.provider._id,
            wardId: new Types.ObjectId(wardId),
            status: AdmissionStatus.ADMITTED,
          })
          .sort({ bedLabel: 1 })
          .exec()
      : [];
    if (!stays.length)
      throw new NotFoundException('There are no patients on this ward');
    const rows: string[][] = [];
    for (const a of stays) {
      const [allergies, note, v] = await Promise.all([
        this.allergies(actor, a),
        this.entryModel
          .findOne({
            admissionId: a._id,
            kind: { $in: ['handover', 'round'] },
            struckAt: null,
          })
          .sort({ at: -1 })
          .exec(),
        this.vitalModel
          .findOne({ admissionId: a._id })
          .sort({ at: -1 })
          .lean()
          .exec(),
      ]);
      const readings = v && [
        v.hr && `HR ${v.hr}`,
        v.systolic && `BP ${v.systolic}/${v.diastolic ?? '—'}`,
        v.spo2 && `SpO2 ${v.spo2}%`,
        v.rr && `RR ${v.rr}`,
        v.tempC && `${v.tempC} C`,
      ];
      rows.push([
        a.bedLabel,
        `${a.patientName}, ${a.admissionNo}. ${a.reason}${a.attendingName ? `. ${a.attendingName}` : ''}`,
        [
          allergies.join(', ') || 'Allergies not recorded',
          a.diet && (a.diet.type === 'npo' ? 'FASTING' : `${a.diet.type} diet`),
        ]
          .filter(Boolean)
          .join('. '),
        readings
          ? `${readings.filter(Boolean).join(', ')} at ${slotNow(v.at).time}`
          : 'None',
        note ? `${note.text} (${note.byName}, ${slotNow(note.at).time})` : '',
      ]);
    }
    const ward = stays[0].wardName;
    return {
      buffer: this.documents.handoverPdf(
        ward,
        rows,
        actor.member.fullName,
        actor.provider,
        await this.documents.brand(actor.provider),
      ),
      fileName: `Handover ${ward}.pdf`,
    };
  }

  // ── helpers (also used by the consent service) ────────────────────────────

  async load(actor: PartnerActor, id: string): Promise<AdmissionDocument> {
    const a = Types.ObjectId.isValid(id)
      ? await this.admissionModel
          .findOne({ _id: id, providerId: actor.provider._id })
          .exec()
      : null;
    if (!a) throw new NotFoundException('Admission not found');
    return a;
  }

  async loadOpen(actor: PartnerActor, id: string): Promise<AdmissionDocument> {
    const a = await this.load(actor, id);
    if (a.status !== AdmissionStatus.ADMITTED)
      throw new ConflictException(
        'The patient is discharged, so the case file is read-only',
      );
    return a;
  }

  async record(actor: PartnerActor, a: AdmissionDocument, change: string) {
    await this.audit.record({
      actorId: actor.userId,
      action: AuditAction.PARTNER_ADMISSION_UPDATE,
      targetType: 'PartnerAdmission',
      targetId: a.id as string,
      metadata: {
        providerId: actor.provider.id as string,
        ...(a.patientId && { patientId: a.patientId.toString() }),
        label: `${a.admissionNo}: ${change}`,
      },
      ipAddress: actor.ip,
    });
    this.live.publish(a.providerId, 'wards');
  }

  private by(actor: PartnerActor) {
    return {
      byMemberId: actor.member._id,
      byName: actor.member.fullName,
      byRole: actor.member.role,
    };
  }

  /** Nothing can be dated before admission or in the future. */
  private when(a: AdmissionDocument, at?: string) {
    const d = at ? new Date(at) : new Date();
    if (d < a.admittedAt || d.getTime() > Date.now() + 60_000)
      throw new BadRequestException(
        'The time must be between admission and now',
      );
    return d;
  }

  private async loadEntry(actor: PartnerActor, id: string) {
    const e = Types.ObjectId.isValid(id)
      ? await this.entryModel
          .findOne({ _id: id, providerId: actor.provider._id })
          .exec()
      : null;
    if (!e) throw new NotFoundException('Entry not found');
    return e;
  }

  private entryView(e: CaseEntryDocument) {
    return {
      id: e.id as string,
      kind: e.kind,
      title: e.title ?? null,
      text: e.text,
      at: e.at.toISOString(),
      toName: e.toName ?? null,
      toMemberId: e.toMemberId?.toString() ?? null,
      replyTo: e.replyTo?.toString() ?? null,
      byMemberId: e.byMemberId?.toString() ?? null,
      byName: e.byName,
      byRole: e.byRole ?? null,
      struck: e.struckAt
        ? {
            at: e.struckAt.toISOString(),
            byName: e.struckByName ?? '',
            reason: e.struckReason ?? '',
          }
        : null,
    };
  }

  /** Opening the clinical file is a record access, logged once per half hour. */
  private async logView(actor: PartnerActor, a: AdmissionDocument) {
    const recent = await this.auditModel.exists({
      actorId: new Types.ObjectId(actor.userId),
      action: AuditAction.PARTNER_PATIENT_VIEW,
      targetId: a.id as string,
      createdAt: { $gte: new Date(Date.now() - VIEW_WINDOW_MS) },
    });
    if (recent) return;
    await this.audit.record({
      actorId: actor.userId,
      action: AuditAction.PARTNER_PATIENT_VIEW,
      targetType: 'PartnerAdmission',
      targetId: a.id as string,
      metadata: {
        providerId: actor.provider.id as string,
        ...(a.patientId && { patientId: a.patientId.toString() }),
        label: `Case file ${a.admissionNo}`,
      },
      ipAddress: actor.ip,
    });
  }
}

export type CaseFile = Awaited<ReturnType<PartnerCaseFileService['file']>>;
