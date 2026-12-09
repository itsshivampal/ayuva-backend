import { PartnerAfterRxService } from './clinical/partner-after-rx.service';
import { AfterRxDto, CertificateDto } from './clinical/dto/after-rx.dto';
import { InsuranceService } from '../core/insurance/insurance.service';
import { PartnerClaimFilesService } from './hospital/partner-claim-files.service';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { UserRole } from '../core/users/schemas/user.schema';
import {
  PartnerCtx,
  PartnerPermGuard,
  RequirePerm,
} from './rbac/partner-perm.guard';
import type { PartnerActor } from './rbac/partner-perm.guard';
import { OrgType, Perm } from './rbac/partner-permissions';
import { PartnerStaffService } from './staff/partner-staff.service';
import {
  DutyStatusDto,
  HandoffDto,
  InviteStaffDto,
  SavePreferenceDto,
  UpdateOwnStaffProfileDto,
  UpdateStaffDto,
} from './staff/dto/staff.dto';
import { PartnerSecurityService } from './security/partner-security.service';
import {
  ActivityQueryDto,
  FreezeAccountDto,
} from './security/dto/security.dto';
import { PartnerNotifySettingsService } from './notify/partner-notify-settings.service';
import { UpdateNotificationSettingsDto } from './notify/dto/notify.dto';
import { PartnerPatientsService } from './clinical/partner-patients.service';
import { PartnerIntakeService } from './clinical/partner-intake.service';
import { PlanUpdatesService } from '../core/plans/plan-updates.service';
import { DeskRegisterDto, IntakeScanDto } from './clinical/dto/intake.dto';
import { PartnerDeskService } from './clinical/partner-desk.service';
import { PartnerChargesService } from './hospital/partner-charges.service';
import {
  AddChargeDto,
  CreateServicePriceDto,
  UpdateServicePriceDto,
  VoidChargeDto,
} from './hospital/dto/charges.dto';
import { Types } from 'mongoose';
import { PartnerTimelineService } from './clinical/partner-timeline.service';
import { PartnerNotesService } from './clinical/partner-notes.service';
import { PartnerPrescriptionsService } from './clinical/partner-prescriptions.service';
import {
  CancelPrescriptionDto,
  CreateNoteDto,
  CreatePrescriptionDto,
  DiagnosisSearchDto,
  NotesQueryDto,
  PatientsQueryDto,
  PrescriptionsQueryDto,
  SaveSketchDto,
  ScribeStructureDto,
  SignPrescriptionDto,
  SuggestCodesDto,
  UpdateNoteDto,
  UpdatePrescriptionDto,
} from './clinical/dto/clinical.dto';
import { PartnerReferralsService } from './referrals/partner-referrals.service';
import {
  CreateReferralDto,
  DirectoryQueryDto,
  ReferralNoteDto,
  ReferralsQueryDto,
  RespondReferralDto,
} from './referrals/dto/referral.dto';
import { PartnerLabCatalogService } from './lab/partner-lab-catalog.service';
import { PartnerLabInventoryService } from './lab/partner-lab-inventory.service';
import { PartnerLabOrdersService } from './lab/partner-lab-orders.service';
import { PartnerLabResultsService } from './lab/partner-lab-results.service';
import { PartnerLabCriticalService } from './lab/partner-lab-critical.service';
import { PartnerLabCounterService } from './lab/partner-lab-counter.service';
import { PartnerImagingReportService } from './lab/partner-imaging-report.service';
import { ImagingReportDto } from './lab/dto/imaging-report.dto';
import { PartnerTrendLinksService } from './lab/partner-trend-links.service';
import { PartnerImagingSynthesisService } from './lab/partner-imaging-synthesis.service';
import { ReorderStockDto } from './hospital/dto/stores.dto';
import { PartnerDischargeReadinessService } from './hospital/partner-discharge-readiness.service';
import { LabOrderStatus } from './lab/schemas/lab-order.schema';
import {
  AdjustStockDto,
  AdvanceLabOrderDto,
  CatalogQueryDto,
  CreateCatalogItemDto,
  CreateInventoryItemDto,
  CreateLabOrderDto,
  LabPaymentDto,
  CriticalCalloutDto,
  ImagingMeasurementDto,
  ImagingSynthesisDto,
  LabOrdersQueryDto,
  PrintLabelsDto,
  ReleaseResultDto,
  RemoveImagingDto,
  SampleBoardQueryDto,
  TrackScanDto,
  SaveResultDto,
  ScanSampleDto,
  UpdateCatalogItemDto,
  UpdateInventoryItemDto,
  UpdateLabOrderDto,
  UploadReportDto,
} from './lab/dto/lab.dto';
import { PartnerWardsService } from './hospital/partner-wards.service';
import { PartnerClaimsService } from './hospital/partner-claims.service';
import { PartnerAnalyticsService } from './hospital/partner-analytics.service';
import { PartnerBillPaymentsService } from './hospital/partner-bill-payments.service';
import { PartnerCapacityService } from './hospital/partner-capacity.service';
import {
  AddBedsDto,
  AdmissionsQueryDto,
  AdmitDto,
  AllocateShiftDto,
  AnalyticsQueryDto,
  ClaimReplyDto,
  ClaimsQueryDto,
  ClaimStageDto,
  ClaimStatusDto,
  CreateClaimDto,
  CreateWardDto,
  DischargeDto,
  RecordBillPaymentDto,
  RefundDto,
  SaveWardLayoutDto,
  SetDietDto,
  SetBedStatusDto,
  TransferDto,
  UpdateClaimDto,
  UpdateWardDto,
  VoidBillPaymentDto,
} from './hospital/dto/hospital.dto';
import { AuditLogService } from '../audit-log/audit-log.service';
import { AuditAction } from '../audit-log/schemas/audit-log.schema';

const REPORT_MAX_BYTES = 20 * 1024 * 1024;
const DICOM_MAX_BYTES = 60 * 1024 * 1024;
/** Files per study-folder upload request (the portal sends folders in batches). */
const IMAGING_BATCH_FILES = 25;

function sendFile(
  res: Response,
  buffer: Buffer,
  fileName: string,
  contentType = 'application/pdf',
  inline = true,
) {
  const safe = fileName.replace(/["\r\n]/g, '');
  res.setHeader('Content-Type', contentType);
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename="${safe}"`,
  );
  res.setHeader('Cache-Control', 'no-store');
  res.send(buffer);
}

/** Staff Management & Roster. */
@ApiTags('Partner - Staff')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PartnerPermGuard)
@Roles(UserRole.PARTNER)
@Controller('partner/staff')
export class PartnerStaffController {
  constructor(private readonly staff: PartnerStaffService) {}

  @Get()
  @RequirePerm(Perm.STAFF_VIEW)
  @ApiOperation({
    summary: 'Staff & practitioner roster with roles, duty hours and workload',
  })
  list(@PartnerCtx() a: PartnerActor) {
    return this.staff.list(a);
  }

  @Patch('me')
  @ApiOperation({
    summary: 'Update my own title, phone and registration number',
  })
  updateMe(
    @PartnerCtx() a: PartnerActor,
    @Body() dto: UpdateOwnStaffProfileDto,
  ) {
    return this.staff.updateOwnProfile(a, dto);
  }

  @Post('me/duty')
  @HttpCode(200)
  @ApiOperation({ summary: 'Check in / check out — my on-duty status' })
  myDuty(@PartnerCtx() a: PartnerActor, @Body() dto: DutyStatusDto) {
    return this.staff.setDuty(a, null, dto.onDuty);
  }

  @Put('me/preferences')
  @ApiOperation({
    summary:
      'Save one of my portal preferences (imaging layouts, note macros, sidebar)',
  })
  savePreference(
    @PartnerCtx() a: PartnerActor,
    @Body() dto: SavePreferenceDto,
  ) {
    return this.staff.savePreference(a, dto);
  }

  @Post()
  @RequirePerm(Perm.STAFF_MANAGE)
  @ApiOperation({
    summary: 'Invite a staff member (Admin, Doctor, Nurse, Technician, …)',
  })
  invite(@PartnerCtx() a: PartnerActor, @Body() dto: InviteStaffDto) {
    return this.staff.invite(a, dto);
  }

  @Patch(':id')
  @RequirePerm(Perm.STAFF_MANAGE)
  @ApiOperation({ summary: 'Change role, department, title or duty schedule' })
  update(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdateStaffDto,
  ) {
    return this.staff.update(a, id, dto);
  }

  @Post(':id/suspend')
  @HttpCode(200)
  @RequirePerm(Perm.STAFF_MANAGE)
  suspend(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.staff.suspend(a, id);
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @RequirePerm(Perm.STAFF_MANAGE)
  reactivate(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.staff.reactivate(a, id);
  }

  @Post(':id/duty')
  @HttpCode(200)
  @RequirePerm(Perm.STAFF_MANAGE)
  @ApiOperation({ summary: "Correct a staff member's on-duty status" })
  duty(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: DutyStatusDto,
  ) {
    return this.staff.setDuty(a, id, dto.onDuty);
  }

  @Get(':id/handoff')
  @RequirePerm(Perm.STAFF_MANAGE)
  @ApiOperation({
    summary: "What's still open for this person, and who on duty could take it",
  })
  handoffPreview(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.staff.handoffPreview(a, id);
  }

  @Post(':id/handoff')
  @HttpCode(200)
  @RequirePerm(Perm.STAFF_MANAGE)
  @ApiOperation({
    summary:
      'Pass unreleased lab reports and today’s visits to colleagues on duty',
  })
  handoff(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: HandoffDto,
  ) {
    return this.staff.handoff(a, id, dto);
  }

  @Post(':id/resend-invite')
  @HttpCode(200)
  @RequirePerm(Perm.STAFF_MANAGE)
  resend(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.staff.resendInvite(a, id);
  }

  @Delete(':id')
  @RequirePerm(Perm.STAFF_MANAGE)
  @ApiOperation({ summary: 'Withdraw an unaccepted invitation' })
  revoke(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.staff.revokeInvite(a, id);
  }
}

/** Security & Logs. */
@ApiTags('Partner - Security & Logs')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PartnerPermGuard)
@Roles(UserRole.PARTNER)
@Controller('partner/security')
export class PartnerSecurityController {
  constructor(
    private readonly security: PartnerSecurityService,
    private readonly staff: PartnerStaffService,
  ) {}

  @Get('activity')
  @RequirePerm(Perm.SECURITY_AUDIT)
  @ApiOperation({
    summary:
      'Who accessed which patient record and when, plus staff actions and logins',
  })
  activity(@PartnerCtx() a: PartnerActor, @Query() q: ActivityQueryDto) {
    return this.security.activity(a, q);
  }

  @Get('summary')
  @RequirePerm(Perm.SECURITY_AUDIT)
  summary(@PartnerCtx() a: PartnerActor) {
    return this.security.summary(a);
  }

  @Post('freeze')
  @HttpCode(200)
  @RequirePerm(Perm.STAFF_MANAGE)
  @ApiOperation({
    summary:
      'Freeze account: suspend the login behind a suspicious activity row — access stops immediately',
  })
  freeze(@PartnerCtx() a: PartnerActor, @Body() dto: FreezeAccountDto) {
    return this.staff.freeze(a, dto);
  }
}

/** Notification Center configuration. */
@ApiTags('Partner - Notification Center')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PartnerPermGuard)
@Roles(UserRole.PARTNER)
@Controller('partner/notification-settings')
export class PartnerNotifyController {
  constructor(
    private readonly settings: PartnerNotifySettingsService,
    private readonly audit: AuditLogService,
    private readonly capacity: PartnerCapacityService,
  ) {}

  @Get()
  @RequirePerm(Perm.ORG_SETTINGS)
  get(@PartnerCtx() a: PartnerActor) {
    return this.settings.get(a.provider._id);
  }

  @Put()
  @RequirePerm(Perm.ORG_SETTINGS)
  @ApiOperation({
    summary:
      'Trigger × channel matrix (in-app, email, SMS, desktop, webhook) and webhook endpoint',
  })
  async update(
    @PartnerCtx() a: PartnerActor,
    @Body() dto: UpdateNotificationSettingsDto,
  ) {
    if (dto.capacityRules && a.orgType !== OrgType.HOSPITAL)
      throw new BadRequestException('Capacity warnings are for hospitals');
    if (dto.criticalOnEntry !== undefined && a.orgType !== OrgType.DIAGNOSTIC)
      throw new BadRequestException(
        'Critical-value alerts on entry are for diagnostic centres',
      );
    const result = await this.settings.update(a.provider._id, dto);
    await this.audit.record({
      actorId: a.userId,
      action: AuditAction.PARTNER_SETTINGS_UPDATE,
      targetType: 'PartnerNotificationSettings',
      metadata: {
        providerId: a.provider.id,
        label: 'Notification settings',
        webhook: dto.webhook?.enabled,
        ...(dto.capacityRules && {
          capacityRules: dto.capacityRules.filter((r) => r.enabled).length,
        }),
        ...(dto.criticalOnEntry !== undefined && {
          criticalOnEntry: dto.criticalOnEntry,
        }),
      },
      ipAddress: a.ip,
    });
    // A ward already over a new threshold alerts now, not at the next admission.
    if (dto.capacityRules) await this.capacity.check(a);
    return result;
  }

  @Post('webhook/rotate-secret')
  @HttpCode(200)
  @RequirePerm(Perm.ORG_SETTINGS)
  rotate(@PartnerCtx() a: PartnerActor) {
    return this.settings.rotateSecret(a.provider._id);
  }

  @Post('webhook/test')
  @HttpCode(200)
  @RequirePerm(Perm.ORG_SETTINGS)
  test(@PartnerCtx() a: PartnerActor) {
    return this.settings.sendTest(a.provider._id);
  }

  @Get('webhook/deliveries')
  @RequirePerm(Perm.ORG_SETTINGS)
  deliveries(@PartnerCtx() a: PartnerActor) {
    return this.settings.deliveries(a.provider._id);
  }

  @Get('desktop-triggers')
  @ApiOperation({
    summary:
      'Feed triggers this member’s portal should raise desktop alerts for',
  })
  desktop(@PartnerCtx() a: PartnerActor) {
    return this.settings.desktopTriggers(a.provider._id, a.role);
  }
}

/** Patients, Health Timeline, Clinical Notes (AYUVA Scribe) and E-Rx. */
@ApiTags('Partner - Clinical')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PartnerPermGuard)
@Roles(UserRole.PARTNER)
@Controller('partner')
export class PartnerClinicalController {
  constructor(
    private readonly patients: PartnerPatientsService,
    private readonly timeline: PartnerTimelineService,
    private readonly notes: PartnerNotesService,
    private readonly rx: PartnerPrescriptionsService,
    private readonly after: PartnerAfterRxService,
    private readonly intakeSvc: PartnerIntakeService,
    private readonly planUpdates: PlanUpdatesService,
    private readonly desk: PartnerDeskService,
  ) {}

  @Get('patients')
  @RequirePerm(Perm.PATIENTS_VIEW)
  @ApiOperation({
    summary:
      'Patients linked to the organisation (bookings, shares, referrals, orders, admissions)',
  })
  listPatients(@PartnerCtx() a: PartnerActor, @Query() q: PatientsQueryDto) {
    return this.patients.list(a, q);
  }

  @Get('plan')
  @ApiOperation({
    summary:
      "The organisation's subscription tier (its owner's plan) and the features it switches off, for upgrade prompts",
  })
  async plan(@PartnerCtx() a: PartnerActor) {
    const owner = a.provider.ownerUserId?.toString();
    return owner
      ? this.planUpdates.myPlan(owner)
      : { tier: 'free', name: 'Free', disabledFeatures: [], upgrades: {} };
  }

  @Post('patients/intake')
  @RequirePerm(Perm.PATIENTS_VIEW)
  @ApiOperation({
    summary:
      'Register a patient by scanning their AYUVA profile QR: name, time zone and emergency contact pre-filled; they join this patient list',
  })
  intake(@PartnerCtx() a: PartnerActor, @Body() dto: IntakeScanDto) {
    return this.intakeSvc.scan(a, dto.code);
  }

  @Post('patients/register')
  @RequirePerm(Perm.PATIENTS_VIEW)
  @ApiOperation({
    summary:
      'Register a patient at the desk without the app: gets a hospital number and joins this patient list (409 if the phone is already registered here)',
  })
  registerAtDesk(@PartnerCtx() a: PartnerActor, @Body() dto: DeskRegisterDto) {
    return this.desk.register(a, dto);
  }

  @Post('patients/:id/link-app')
  @RequirePerm(Perm.PATIENTS_VIEW)
  @ApiOperation({
    summary:
      "Link a desk-registered patient to their AYUVA account by scanning the app's registration QR; this organisation's records move to the account",
  })
  linkApp(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: IntakeScanDto,
  ) {
    return this.desk.linkApp(a, id, dto.code);
  }

  @Get('patients/:id')
  @RequirePerm(Perm.PATIENTS_VIEW)
  async patient(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    const summary = await this.patients.summary(a, id);
    return {
      ...summary,
      desk: await this.desk.details(a.provider._id, new Types.ObjectId(summary.id)),
    };
  }

  @Get('patients/:id/timeline')
  @RequirePerm(Perm.PATIENTS_VIEW)
  @ApiOperation({
    summary:
      'Chronological health timeline; shared vault records need records.view and are access-logged',
  })
  patientTimeline(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.timeline.timeline(a, id);
  }

  @Post('scribe/structure')
  @HttpCode(200)
  @RequirePerm(Perm.CLINICAL_WRITE)
  @ApiOperation({
    summary:
      'AYUVA Scribe: structure the doctor’s own typed/dictated notes (mock until the AI model is live)',
  })
  structure(@PartnerCtx() a: PartnerActor, @Body() dto: ScribeStructureDto) {
    return this.notes.structure(a, dto.text);
  }

  @Post('scribe/codes')
  @HttpCode(200)
  @RequirePerm(Perm.CLINICAL_WRITE)
  @ApiOperation({
    summary:
      'Coding assistant: ICD-11 / SNOMED CT codes the note sections name — a provisional draft, nothing is saved',
  })
  suggestCodes(@PartnerCtx() a: PartnerActor, @Body() dto: SuggestCodesDto) {
    return this.notes.suggestCodes(a, { ...dto });
  }

  @Get('diagnosis-codes')
  @RequirePerm(Perm.CLINICAL_WRITE)
  @ApiOperation({
    summary:
      'ICD-11 / SNOMED CT diagnosis search — coded diagnoses for notes and e-prescriptions',
  })
  diagnosisCodes(@Query() q: DiagnosisSearchDto) {
    return this.notes.diagnosisCodes(q.q);
  }

  @Get('notes')
  @RequirePerm(Perm.PATIENTS_VIEW)
  listNotes(@PartnerCtx() a: PartnerActor, @Query() q: NotesQueryDto) {
    return this.notes.list(a, q);
  }

  @Get('notes/:id')
  @RequirePerm(Perm.PATIENTS_VIEW)
  note(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.notes.get(a, id);
  }

  @Get('notes/:id/pdf')
  @RequirePerm(Perm.PATIENTS_VIEW)
  async notePdf(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const note = await this.notes.loadReadable(a, id);
    sendFile(
      res,
      await this.notes.pdf(a, note),
      `Visit summary ${note.patientName}.pdf`,
    );
  }

  @Post('notes')
  @RequirePerm(Perm.CLINICAL_WRITE)
  createNote(@PartnerCtx() a: PartnerActor, @Body() dto: CreateNoteDto) {
    return this.notes.create(a, dto);
  }

  @Patch('notes/:id')
  @RequirePerm(Perm.CLINICAL_WRITE)
  updateNote(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdateNoteDto,
  ) {
    return this.notes.update(a, id, dto);
  }

  @Post('notes/:id/sign')
  @HttpCode(200)
  @RequirePerm(Perm.CLINICAL_WRITE)
  signNote(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.notes.sign(a, id);
  }

  @Post('notes/:id/sketches')
  @RequirePerm(Perm.CLINICAL_WRITE)
  @ApiOperation({
    summary:
      'Add a drawing (anatomical outline or blank) to a draft note; printed on the visit summary',
  })
  addSketch(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: SaveSketchDto,
  ) {
    return this.notes.addSketch(a, id, dto);
  }

  @Put('notes/:id/sketches/:sketchId')
  @RequirePerm(Perm.CLINICAL_WRITE)
  replaceSketch(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Param('sketchId') sketchId: string,
    @Body() dto: SaveSketchDto,
  ) {
    return this.notes.replaceSketch(a, id, sketchId, dto);
  }

  @Delete('notes/:id/sketches/:sketchId')
  @RequirePerm(Perm.CLINICAL_WRITE)
  removeSketch(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Param('sketchId') sketchId: string,
  ) {
    return this.notes.removeSketch(a, id, sketchId);
  }

  @Post('notes/:id/share')
  @HttpCode(200)
  @RequirePerm(Perm.CLINICAL_WRITE)
  @ApiOperation({
    summary: "Send the signed visit summary to the patient's Medical Vault",
  })
  shareNote(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.notes.shareWithPatient(a, id);
  }

  @Delete('notes/:id')
  @RequirePerm(Perm.CLINICAL_WRITE)
  deleteNote(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.notes.remove(a, id);
  }

  @Get('prescriptions')
  @RequirePerm(Perm.PATIENTS_VIEW)
  listRx(@PartnerCtx() a: PartnerActor, @Query() q: PrescriptionsQueryDto) {
    return this.rx.list(a, q);
  }

  @Get('prescriptions/:id')
  @RequirePerm(Perm.PATIENTS_VIEW)
  getRx(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.rx.get(a, id);
  }

  @Get('prescriptions/:id/pdf')
  @RequirePerm(Perm.PATIENTS_VIEW)
  async rxPdf(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { buffer, fileName } = await this.rx.pdf(a, id);
    sendFile(res, buffer, fileName);
  }

  @Get('prescriptions/:id/signature')
  @RequirePerm(Perm.PATIENTS_VIEW)
  async rxSignature(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const buffer = await this.rx.signatureImage(a, id);
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  }

  @Post('prescriptions')
  @RequirePerm(Perm.CLINICAL_WRITE)
  createRx(@PartnerCtx() a: PartnerActor, @Body() dto: CreatePrescriptionDto) {
    return this.rx.create(a, dto);
  }

  @Patch('prescriptions/:id')
  @RequirePerm(Perm.CLINICAL_WRITE)
  updateRx(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdatePrescriptionDto,
  ) {
    return this.rx.update(a, id, dto);
  }

  @Post('prescriptions/:id/after')
  @HttpCode(200)
  @RequirePerm(Perm.CLINICAL_WRITE)
  @ApiOperation({
    summary:
      'With a signed prescription: tests to book, the follow-up, a certificate',
  })
  afterRx(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: AfterRxDto,
  ) {
    return this.after.send(a, id, dto);
  }

  @Get('prescriptions/:id/certificate.pdf')
  @RequirePerm(Perm.CLINICAL_WRITE)
  async certificate(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Query() dto: CertificateDto,
    @Res() res: Response,
  ) {
    const { buffer, fileName } = await this.after.certificate(a, id, dto);
    sendFile(res, buffer, fileName);
  }

  @Post('prescriptions/:id/sign')
  @HttpCode(200)
  @RequirePerm(Perm.CLINICAL_WRITE)
  @ApiOperation({
    summary:
      'Sign: freezes the Rx, delivers the PDF to the patient vault and optionally a pharmacy',
  })
  signRx(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: SignPrescriptionDto,
  ) {
    return this.rx.sign(a, id, dto);
  }

  @Post('prescriptions/:id/cancel')
  @HttpCode(200)
  @RequirePerm(Perm.CLINICAL_WRITE)
  cancelRx(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: CancelPrescriptionDto,
  ) {
    return this.rx.cancel(a, id, dto.reason);
  }

  @Delete('prescriptions/:id')
  @RequirePerm(Perm.CLINICAL_WRITE)
  deleteRx(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.rx.remove(a, id);
  }
}

/** Referral Outbox / Referral Management. */
@ApiTags('Partner - Referrals')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PartnerPermGuard)
@Roles(UserRole.PARTNER)
@Controller('partner/referrals')
export class PartnerReferralsController {
  constructor(private readonly referrals: PartnerReferralsService) {}

  @Get()
  @RequirePerm(Perm.REFERRALS_VIEW)
  list(@PartnerCtx() a: PartnerActor, @Query() q: ReferralsQueryDto) {
    return this.referrals.list(a, q);
  }

  @Get('directory')
  @RequirePerm(Perm.REFERRALS_MANAGE)
  @ApiOperation({
    summary:
      'Verified Ayuva doctors, hospitals and diagnostic centres to refer to',
  })
  directory(@PartnerCtx() a: PartnerActor, @Query() q: DirectoryQueryDto) {
    return this.referrals.directory(a, q);
  }

  @Get(':id')
  @RequirePerm(Perm.REFERRALS_VIEW)
  get(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.referrals.get(a, id);
  }

  @Get(':id/letter')
  @RequirePerm(Perm.REFERRALS_VIEW)
  async letter(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { buffer, fileName } = await this.referrals.letter(a, id);
    sendFile(res, buffer, fileName);
  }

  @Post()
  @RequirePerm(Perm.REFERRALS_MANAGE)
  create(@PartnerCtx() a: PartnerActor, @Body() dto: CreateReferralDto) {
    return this.referrals.create(a, dto);
  }

  @Post(':id/respond')
  @HttpCode(200)
  @RequirePerm(Perm.REFERRALS_MANAGE)
  respond(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: RespondReferralDto,
  ) {
    return this.referrals.respond(a, id, dto.decision, dto.note);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePerm(Perm.REFERRALS_MANAGE)
  complete(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ReferralNoteDto,
  ) {
    return this.referrals.complete(a, id, dto.note);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePerm(Perm.REFERRALS_MANAGE)
  cancel(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ReferralNoteDto,
  ) {
    return this.referrals.cancel(a, id, dto.note);
  }
}

/** Diagnostic centre: Lab Queue, Report Builder/Uploader, Imaging, Test Catalog, Inventory. */
@ApiTags('Partner - Lab')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PartnerPermGuard)
@Roles(UserRole.PARTNER)
@Controller('partner/lab')
export class PartnerLabController {
  constructor(
    private readonly catalog: PartnerLabCatalogService,
    private readonly inventory: PartnerLabInventoryService,
    private readonly orders: PartnerLabOrdersService,
    private readonly results: PartnerLabResultsService,
    private readonly critical: PartnerLabCriticalService,
    private readonly trendLinks: PartnerTrendLinksService,
    private readonly synthesis: PartnerImagingSynthesisService,
    private readonly counter: PartnerLabCounterService,
    private readonly imagingReport: PartnerImagingReportService,
  ) {}

  @Get('orders/:id/imaging-report')
  @RequirePerm(Perm.LAB_ORDERS_VIEW)
  getImagingReport(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.imagingReport.get(a, id);
  }

  @Put('orders/:id/imaging-report')
  @RequirePerm(Perm.LAB_REPORTS_DRAFT)
  @ApiOperation({
    summary: 'The scan report written in the viewer; signed with result/release',
  })
  saveImagingReport(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ImagingReportDto,
  ) {
    return this.imagingReport.save(a, id, dto);
  }

  @Post('orders/:id/key-images')
  @RequirePerm(Perm.LAB_REPORTS_DRAFT)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 4 * 1024 * 1024 },
    }),
  )
  addKeyImage(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('caption') caption?: string,
  ) {
    return this.imagingReport.addImage(a, id, file, caption);
  }

  @Get('orders/:id/key-images/:imageId')
  @RequirePerm(Perm.LAB_ORDERS_VIEW)
  async keyImage(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Param('imageId') imageId: string,
    @Res() res: Response,
  ) {
    const buffer = await this.imagingReport.image(a, id, imageId);
    res.type('image/jpeg').set('Cache-Control', 'private, no-store').send(buffer);
  }

  @Delete('orders/:id/key-images/:imageId')
  @RequirePerm(Perm.LAB_REPORTS_DRAFT)
  removeKeyImage(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Param('imageId') imageId: string,
  ) {
    return this.imagingReport.removeImage(a, id, imageId);
  }

  @Post('orders/:id/trend-link')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_REPORTS_RELEASE)
  @ApiOperation({
    summary:
      "A new 'results over time' link for a released report (earlier links stop working)",
  })
  async newTrendLink(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    const order = await this.orders.load(a, id);
    if (order.status !== LabOrderStatus.DELIVERED)
      throw new BadRequestException('Release the report first');
    const link = await this.trendLinks.create(a, order);
    if (!link)
      throw new BadRequestException(
        'The patient has no mobile number or birth date on record to protect the link with',
      );
    return link;
  }

  @Post('orders/:id/trend-link/revoke')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_REPORTS_RELEASE)
  async revokeTrendLink(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
  ) {
    return this.trendLinks.revoke(a, await this.orders.load(a, id));
  }

  @Get('critical')
  @RequirePerm(Perm.LAB_REPORTS_DRAFT)
  @ApiOperation({
    summary:
      'Critical-value board: open panic values with call-out and escalation state',
  })
  criticalBoard(@PartnerCtx() a: PartnerActor) {
    return this.critical.board(a);
  }

  // Catalogue
  @Get('catalog')
  @RequirePerm(Perm.LAB_ORDERS_VIEW)
  listCatalog(@PartnerCtx() a: PartnerActor, @Query() q: CatalogQueryDto) {
    return this.catalog.list(a, q);
  }

  @Post('catalog')
  @RequirePerm(Perm.LAB_CATALOG)
  createTest(@PartnerCtx() a: PartnerActor, @Body() dto: CreateCatalogItemDto) {
    return this.catalog.create(a, dto);
  }

  @Post('catalog/import-starter')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_CATALOG)
  @ApiOperation({
    summary:
      'Import common tests with starter reference ranges (lab must verify against its analysers)',
  })
  importStarter(@PartnerCtx() a: PartnerActor) {
    return this.catalog.importStarter(a);
  }

  @Patch('catalog/:id')
  @RequirePerm(Perm.LAB_CATALOG)
  updateTest(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdateCatalogItemDto,
  ) {
    return this.catalog.update(a, id, dto);
  }

  // Inventory
  @Get('inventory')
  @RequirePerm(Perm.LAB_INVENTORY)
  listInventory(@PartnerCtx() a: PartnerActor) {
    return this.inventory.list(a);
  }

  @Post('inventory')
  @RequirePerm(Perm.LAB_INVENTORY)
  createItem(
    @PartnerCtx() a: PartnerActor,
    @Body() dto: CreateInventoryItemDto,
  ) {
    return this.inventory.create(a, dto);
  }

  @Patch('inventory/:id')
  @RequirePerm(Perm.LAB_INVENTORY)
  updateItem(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdateInventoryItemDto,
  ) {
    return this.inventory.update(a, id, dto);
  }

  @Post('inventory/:id/adjust')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_INVENTORY)
  adjust(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: AdjustStockDto,
  ) {
    return this.inventory.adjust(a, id, dto);
  }

  @Post('inventory/:id/reorder')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_INVENTORY)
  @ApiOperation({
    summary:
      "Ask the item's supplier for more on WhatsApp (or get a wa.me link to send it)",
  })
  reorderInventory(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ReorderStockDto,
  ) {
    return this.inventory.reorder(a, id, dto.quantity);
  }

  @Delete('inventory/:id')
  @RequirePerm(Perm.LAB_INVENTORY)
  removeItem(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.inventory.remove(a, id);
  }

  // Orders (Lab Queue)
  @Get('summary')
  @RequirePerm(Perm.LAB_ORDERS_VIEW)
  summary(@PartnerCtx() a: PartnerActor) {
    return this.orders.summary(a);
  }

  @Get('orders')
  @RequirePerm(Perm.LAB_ORDERS_VIEW)
  listOrders(@PartnerCtx() a: PartnerActor, @Query() q: LabOrdersQueryDto) {
    return this.orders.list(a, q);
  }

  // Sample tracking (barcode stations)
  @Post('scan')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_ORDERS_MANAGE)
  @ApiOperation({
    summary:
      'Tracking-station scan: finds the vial by barcode and records collected / received / in analysis / stored / rejected',
  })
  trackScan(@PartnerCtx() a: PartnerActor, @Body() dto: TrackScanDto) {
    return this.orders.trackScan(a, dto);
  }

  @Get('samples')
  @RequirePerm(Perm.LAB_ORDERS_VIEW)
  sampleBoard(@PartnerCtx() a: PartnerActor, @Query() q: SampleBoardQueryDto) {
    return this.orders.sampleBoard(a, q);
  }

  @Post('orders/:id/labels')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_ORDERS_MANAGE)
  @ApiOperation({
    summary:
      'Create barcode labels for the vials an order needs; returns the labels to print',
  })
  printLabels(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: PrintLabelsDto,
  ) {
    return this.orders.printLabels(a, id, dto);
  }

  @Get('orders/:id')
  @RequirePerm(Perm.LAB_ORDERS_VIEW)
  getOrder(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.orders.get(a, id);
  }

  @Post('orders')
  @RequirePerm(Perm.LAB_ORDERS_MANAGE)
  createOrder(@PartnerCtx() a: PartnerActor, @Body() dto: CreateLabOrderDto) {
    return this.counter.create(a, dto);
  }

  @Post('orders/:id/payment')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_ORDERS_MANAGE)
  @ApiOperation({ summary: 'Take payment for an order and give a receipt' })
  payOrder(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: LabPaymentDto,
  ) {
    return this.counter.pay(a, id, dto);
  }

  @Get('orders/:id/slip.pdf')
  @RequirePerm(Perm.LAB_ORDERS_VIEW)
  @ApiOperation({ summary: 'Itemised bill with the collection slip' })
  async orderSlip(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { buffer, fileName } = await this.counter.slip(a, id);
    sendFile(res, buffer, fileName);
  }

  @Post('orders/:id/rx')
  @RequirePerm(Perm.LAB_ORDERS_MANAGE)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload or attach a Referring Doctor Rx (PDF/image)' })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  uploadReferringRx(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.orders.attachRx(a, id, file);
  }

  @Get('orders/:id/rx')
  @RequirePerm(Perm.LAB_ORDERS_VIEW)
  @ApiOperation({ summary: 'View or download the attached Referring Doctor Rx' })
  async getReferringRx(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { buffer, fileName, mimeType } = await this.orders.getRx(a, id);
    res.setHeader('Content-Type', mimeType);
    const safe = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");
    res.setHeader('Content-Disposition', `inline; filename="${safe}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  }

  @Patch('orders/:id')
  @RequirePerm(Perm.LAB_ORDERS_MANAGE)
  @ApiOperation({
    summary:
      'Assign technician / phlebotomist, priority, collection, payment, PACS link',
  })
  updateOrder(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdateLabOrderDto,
  ) {
    return this.orders.update(a, id, dto);
  }

  @Post('orders/:id/status')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_ORDERS_MANAGE)
  advance(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: AdvanceLabOrderDto,
  ) {
    return this.orders.advance(a, id, dto);
  }

  @Post('orders/:id/samples/scan')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_ORDERS_MANAGE)
  @ApiOperation({
    summary:
      'Vial barcode scan: links a new tube, confirms a linked one, or flags a tube that belongs to another order',
  })
  scanSample(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ScanSampleDto,
  ) {
    return this.orders.scanSample(a, id, dto);
  }

  @Post('orders/:id/critical-callout')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_REPORTS_DRAFT)
  @ApiOperation({
    summary: 'Record who was told about a critical (panic) value, and how',
  })
  criticalCallout(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: CriticalCalloutDto,
  ) {
    return this.orders.criticalCallout(a, id, dto);
  }

  @Get('collectors')
  @RequirePerm(Perm.LAB_ORDERS_VIEW)
  @ApiOperation({
    summary:
      'Field collectors for home collections — on duty first, then by pending visits',
  })
  collectors(@PartnerCtx() a: PartnerActor) {
    return this.orders.collectors(a);
  }

  // Results (Report Builder / Uploader)
  @Get('orders/:id/result')
  @RequirePerm(Perm.LAB_ORDERS_VIEW)
  getResult(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.results.get(a, id);
  }

  @Put('orders/:id/result')
  @RequirePerm(Perm.LAB_REPORTS_DRAFT)
  saveResult(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: SaveResultDto,
  ) {
    return this.results.save(a, id, dto);
  }

  @Get('orders/:id/result/preview')
  @RequirePerm(Perm.LAB_ORDERS_VIEW)
  async preview(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { buffer, fileName } = await this.results.preview(a, id);
    sendFile(res, buffer, fileName);
  }

  @Post('orders/:id/result/release')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_REPORTS_RELEASE)
  @ApiOperation({
    summary:
      "Sign off and deliver the report to the patient's vault; alerts the referrer (critical → emergency alert)",
  })
  release(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ReleaseResultDto,
  ) {
    return this.results.release(a, id, dto);
  }

  @Post('orders/:id/report-upload')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_REPORTS_RELEASE)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: REPORT_MAX_BYTES },
    }),
  )
  upload(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadReportDto,
  ) {
    return this.results.upload(a, id, file, dto);
  }

  // Imaging (DICOM)
  @Get('imaging/referred')
  @RequirePerm(Perm.IMAGING_VIEW)
  @ApiOperation({
    summary:
      'Studies from diagnostic centres for patients my organisation referred',
  })
  referredImaging(
    @PartnerCtx() a: PartnerActor,
    @Query('patientId') patientId?: string,
  ) {
    return this.orders.referredImaging(a, patientId);
  }

  @Post('orders/:id/imaging')
  @RequirePerm(Perm.LAB_ORDERS_MANAGE)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: DICOM_MAX_BYTES },
    }),
  )
  addImaging(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('description') description?: string,
  ) {
    return this.orders.addImaging(a, id, file, description);
  }

  @Post('orders/:id/imaging/batch')
  @RequirePerm(Perm.LAB_ORDERS_MANAGE)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Attach part of a study folder (up to 25 files): DICOM slices, ECG, video loops or slides',
  })
  @UseInterceptors(
    FilesInterceptor('files', IMAGING_BATCH_FILES, {
      storage: memoryStorage(),
      limits: { fileSize: DICOM_MAX_BYTES, files: IMAGING_BATCH_FILES },
    }),
  )
  addImagingBatch(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    return this.orders.addImagingBatch(a, id, files);
  }

  @Post('orders/:id/imaging/remove')
  @HttpCode(200)
  @RequirePerm(Perm.LAB_ORDERS_MANAGE)
  @ApiOperation({
    summary: 'Remove several imaging files (e.g. a whole series)',
  })
  removeImagingMany(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: RemoveImagingDto,
  ) {
    return this.orders.removeImagingMany(a, id, dto.fileIds);
  }

  @Post('orders/:id/imaging/measurement')
  @HttpCode(200)
  @RequirePerm(Perm.IMAGING_VIEW)
  @ApiOperation({
    summary: 'Audit a measurement drawn, changed or removed on a study',
  })
  recordMeasurement(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ImagingMeasurementDto,
  ) {
    return this.orders.recordMeasurement(a, id, dto);
  }

  @Post('orders/:id/imaging/synthesis')
  @HttpCode(200)
  @RequirePerm(Perm.IMAGING_VIEW)
  @ApiOperation({
    summary:
      "Imaging + lab support alerts for the viewer: the study beside the patient's results from around the same time and the measurements drawn on it",
  })
  imagingSynthesis(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ImagingSynthesisDto,
  ) {
    return this.synthesis.forOrder(a, id, dto.measurements ?? []);
  }

  @Get('orders/:id/imaging/:fileId')
  @RequirePerm(Perm.IMAGING_VIEW)
  async readImaging(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Param('fileId') fileId: string,
    @Res() res: Response,
  ) {
    const { buffer, fileName, mime } = await this.orders.readImaging(
      a,
      id,
      fileId,
    );
    sendFile(res, buffer, fileName, mime, false);
  }

  @Delete('orders/:id/imaging/:fileId')
  @RequirePerm(Perm.LAB_ORDERS_MANAGE)
  removeImaging(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Param('fileId') fileId: string,
  ) {
    return this.orders.removeImaging(a, id, fileId);
  }
}

/** Hospital: wards & admissions, claims, analytics, billing. */
@ApiTags('Partner - Hospital & Analytics')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PartnerPermGuard)
@Roles(UserRole.PARTNER)
@Controller('partner')
export class PartnerHospitalController {
  constructor(
    private readonly wards: PartnerWardsService,
    private readonly claims: PartnerClaimsService,
    private readonly analytics: PartnerAnalyticsService,
    private readonly billPayments: PartnerBillPaymentsService,
    private readonly claimFiles: PartnerClaimFilesService,
    private readonly linkedPatients: PartnerPatientsService,
    private readonly patientInsurances: InsuranceService,
    private readonly readinessSvc: PartnerDischargeReadinessService,
    private readonly charges: PartnerChargesService,
  ) {}

  @Get('wards')
  @RequirePerm(Perm.WARDS_VIEW)
  @ApiOperation({ summary: 'Bed board: wards with live bed status' })
  listWards(@PartnerCtx() a: PartnerActor) {
    return this.wards.listWards(a);
  }

  @Get('wards/census')
  @RequirePerm(Perm.WARDS_VIEW)
  census(@PartnerCtx() a: PartnerActor) {
    return this.wards.census(a);
  }

  @Post('wards')
  @RequirePerm(Perm.ORG_SETTINGS)
  createWard(@PartnerCtx() a: PartnerActor, @Body() dto: CreateWardDto) {
    return this.wards.createWard(a, dto);
  }

  @Patch('wards/:id')
  @RequirePerm(Perm.ORG_SETTINGS)
  updateWard(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdateWardDto,
  ) {
    return this.wards.updateWard(a, id, dto);
  }

  @Patch('wards/:id/layout')
  @RequirePerm(Perm.ORG_SETTINGS)
  @ApiOperation({ summary: 'Arrange the ward’s beds on its floor plan' })
  saveWardLayout(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: SaveWardLayoutDto,
  ) {
    return this.wards.saveLayout(a, id, dto);
  }

  @Post('wards/:id/beds')
  @RequirePerm(Perm.ORG_SETTINGS)
  addBeds(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: AddBedsDto,
  ) {
    return this.wards.addBeds(a, id, dto);
  }

  @Patch('wards/:id/beds/:bedId')
  @RequirePerm(Perm.WARDS_MANAGE)
  setBed(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Param('bedId') bedId: string,
    @Body() dto: SetBedStatusDto,
  ) {
    return this.wards.setBedStatus(a, id, bedId, dto.status);
  }

  @Delete('wards/:id')
  @RequirePerm(Perm.ORG_SETTINGS)
  removeWard(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.wards.removeWard(a, id);
  }

  @Get('admissions')
  @RequirePerm(Perm.WARDS_VIEW)
  async admissions(
    @PartnerCtx() a: PartnerActor,
    @Query() q: AdmissionsQueryDto,
  ) {
    const rows = await this.wards.listAdmissions(a, q);
    // The running bill per admission, for the "Unpaid balance" badge.
    const bills = await this.charges.balances(
      a,
      rows.map((r) => r.id),
    );
    return rows.map((r) => ({ ...r, billing: bills.get(r.id) ?? null }));
  }

  // ── Price list and admission charges (permissions checked in the service:
  //    ward staff or billing see and add; only admins edit prices) ──────────

  @Get('service-prices')
  @ApiOperation({ summary: "The hospital's price list (add ?all=1 for hidden items)" })
  prices(@PartnerCtx() a: PartnerActor, @Query('all') all?: string) {
    return this.charges.prices(a, all === '1');
  }

  @Post('service-prices')
  @RequirePerm(Perm.ORG_SETTINGS)
  createPrice(@PartnerCtx() a: PartnerActor, @Body() dto: CreateServicePriceDto) {
    return this.charges.createPrice(a, dto);
  }

  @Patch('service-prices/:id')
  @RequirePerm(Perm.ORG_SETTINGS)
  updatePrice(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdateServicePriceDto,
  ) {
    return this.charges.updatePrice(a, id, dto);
  }

  @Get('admissions/:id/charges')
  @ApiOperation({
    summary: 'The running bill: charges, GST, desk receipts and the balance (never blocks discharge)',
  })
  admissionBill(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.charges.bill(a, id);
  }

  @Post('admissions/:id/charges')
  addCharge(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: AddChargeDto,
  ) {
    return this.charges.addCharge(a, id, dto);
  }

  @Post('charges/:id/void')
  @HttpCode(200)
  voidCharge(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: VoidChargeDto,
  ) {
    return this.charges.voidCharge(a, id, dto);
  }

  @Get('admissions/:id/bill.pdf')
  async billPdf(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { buffer, fileName } = await this.charges.billPdf(a, id);
    sendFile(res, buffer, fileName);
  }

  @Get('admissions/:id/summary.pdf')
  @RequirePerm(Perm.WARDS_VIEW)
  @ApiOperation({ summary: 'Print the discharge summary (any discharged admission, walk-ins too)' })
  async dischargeSummaryPdf(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { buffer, fileName } = await this.charges.dischargeSummaryPdf(a, id);
    sendFile(res, buffer, fileName);
  }

  @Get('admissions/readiness')
  @RequirePerm(Perm.WARDS_VIEW)
  @ApiOperation({
    summary:
      'Rule-based "% discharge ready" per admitted patient (stay, observations, pending labs, billing) — a cue; discharge always needs approval',
  })
  readiness(@PartnerCtx() a: PartnerActor) {
    return this.readinessSvc.forProvider(a);
  }

  @Post('admissions')
  @RequirePerm(Perm.WARDS_MANAGE)
  admit(@PartnerCtx() a: PartnerActor, @Body() dto: AdmitDto) {
    return this.wards.admit(a, dto);
  }

  @Post('admissions/:id/transfer')
  @HttpCode(200)
  @RequirePerm(Perm.WARDS_MANAGE)
  transfer(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: TransferDto,
  ) {
    return this.wards.transfer(a, id, dto);
  }

  @Patch('admissions/:id/diet')
  @RequirePerm(Perm.WARDS_MANAGE)
  @ApiOperation({ summary: 'Diet or fasting (nothing by mouth), shown on the bed' })
  setDiet(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: SetDietDto,
  ) {
    return this.wards.setDiet(a, id, dto);
  }

  @Post('admissions/:id/discharge')
  @HttpCode(200)
  @RequirePerm(Perm.WARDS_MANAGE)
  discharge(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: DischargeDto,
  ) {
    return this.wards.discharge(a, id, dto);
  }

  @Get('claims')
  @RequirePerm(Perm.CLAIMS_MANAGE)
  listClaims(@PartnerCtx() a: PartnerActor, @Query() q: ClaimsQueryDto) {
    return this.claims.list(a, q);
  }

  @Post('claims')
  @RequirePerm(Perm.CLAIMS_MANAGE)
  createClaim(@PartnerCtx() a: PartnerActor, @Body() dto: CreateClaimDto) {
    return this.claims.create(a, dto);
  }

  @Patch('claims/:id')
  @RequirePerm(Perm.CLAIMS_MANAGE)
  updateClaim(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdateClaimDto,
  ) {
    return this.claims.update(a, id, dto);
  }

  @Get('billing/stays')
  @RequirePerm(Perm.CLAIMS_MANAGE)
  @ApiOperation({ summary: 'Admissions a claim or payment can be linked to' })
  stays(@PartnerCtx() a: PartnerActor) {
    return this.wards.stays(a);
  }

  @Get('claims/:id')
  @RequirePerm(Perm.CLAIMS_MANAGE)
  @ApiOperation({
    summary: 'A claim with its documents, missing items and money split',
  })
  claim(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.claimFiles.detail(a, id);
  }

  @Get('claims/:id/packet.pdf')
  @RequirePerm(Perm.CLAIMS_MANAGE)
  @ApiOperation({ summary: 'Everything for the insurer as one PDF' })
  async claimPacket(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Query('only') only: string | undefined,
    @Res() res: Response,
  ) {
    const { buffer, fileName } = await this.claimFiles.packet(
      a,
      id,
      only?.split(','),
    );
    sendFile(res, buffer, fileName);
  }

  @Post('claims/:id/files')
  @RequirePerm(Perm.CLAIMS_MANAGE)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  addClaimFile(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.claimFiles.addFile(a, id, file);
  }

  @Delete('claims/:id/files/:fileId')
  @RequirePerm(Perm.CLAIMS_MANAGE)
  removeClaimFile(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Param('fileId') fileId: string,
  ) {
    return this.claimFiles.removeFile(a, id, fileId);
  }

  @Post('claims/:id/reply')
  @HttpCode(200)
  @RequirePerm(Perm.CLAIMS_MANAGE)
  @ApiOperation({ summary: 'Answer the insurer’s query' })
  replyToClaim(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ClaimReplyDto,
  ) {
    return this.claimFiles.reply(a, id, dto.note);
  }

  @Post('claims/:id/stage')
  @HttpCode(200)
  @RequirePerm(Perm.CLAIMS_MANAGE)
  @ApiOperation({ summary: 'Ask for an enhancement, or send the final bill' })
  claimStage(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ClaimStageDto,
  ) {
    return this.claims.nextStage(a, id, dto);
  }

  @Post('claims/:id/ask-patient')
  @HttpCode(200)
  @RequirePerm(Perm.CLAIMS_MANAGE)
  @ApiOperation({ summary: 'Tell the patient their share of the bill' })
  askPatient(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.claimFiles.askPatient(a, id);
  }

  /** Insurance the patient saved in their app, for admissions and claims. */
  @Get('patients/:id/insurance')
  @RequirePerm(Perm.PATIENTS_VIEW)
  async patientInsurance(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    const patient = await this.linkedPatients.assertLinked(a, id);
    return { insurance: await this.patientInsurances.get(patient._id) };
  }

  @Post('claims/:id/status')
  @HttpCode(200)
  @RequirePerm(Perm.CLAIMS_MANAGE)
  claimStatus(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ClaimStatusDto,
  ) {
    return this.claims.setStatus(a, id, dto);
  }

  @Get('analytics')
  @RequirePerm(Perm.ANALYTICS)
  @ApiOperation({
    summary:
      'Busy hours, department volume & revenue, staff workload, utilisation',
  })
  analyticsView(@PartnerCtx() a: PartnerActor, @Query() q: AnalyticsQueryDto) {
    return this.analytics.analytics(a, q.days ?? 30);
  }

  @Get('analytics/staffing-forecast')
  @RequirePerm(Perm.ANALYTICS)
  @ApiOperation({
    summary: 'Suggested extra shifts, from past bookings and the roster',
  })
  staffingForecast(@PartnerCtx() a: PartnerActor) {
    return this.analytics.staffingForecast(a);
  }

  @Post('analytics/allocate')
  @HttpCode(200)
  @RequirePerm(Perm.STAFF_MANAGE)
  @ApiOperation({
    summary:
      'Add staff to the duty roster for a busy window (technicians in a lab), lightest load first',
  })
  allocateShift(@PartnerCtx() a: PartnerActor, @Body() dto: AllocateShiftDto) {
    return this.analytics.allocate(a, dto);
  }

  @Get('billing')
  @RequirePerm(Perm.BILLING_VIEW)
  @ApiOperation({
    summary:
      'Revenue today/week/month, payment methods, payouts, lab billing and claims',
  })
  billing(@PartnerCtx() a: PartnerActor, @Query() q: AnalyticsQueryDto) {
    return this.analytics.billing(a, q.days ?? 30);
  }

  @Post('billing/payments')
  @RequirePerm(Perm.BILLING_VIEW)
  @ApiOperation({
    summary:
      'Record a bill settled at the billing desk — split across methods, e.g. cash + insurance',
  })
  recordPayment(
    @PartnerCtx() a: PartnerActor,
    @Body() dto: RecordBillPaymentDto,
  ) {
    return this.billPayments.create(a, dto);
  }

  @Post('billing/payments/:id/refund')
  @HttpCode(200)
  @RequirePerm(Perm.BILLING_VIEW)
  @ApiOperation({ summary: 'Refund all or part of a desk receipt' })
  async refundPayment(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: RefundDto,
  ) {
    return { refundNo: await this.billPayments.refund(a, id, dto) };
  }

  @Post('billing/online-payments/:id/refund')
  @HttpCode(200)
  @RequirePerm(Perm.BILLING_VIEW)
  @ApiOperation({ summary: 'Refund all or part of an online payment' })
  refundOnlinePayment(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: RefundDto,
  ) {
    return this.billPayments.refundOnline(a, id, dto);
  }

  @Post('billing/payments/:id/void')
  @HttpCode(200)
  @RequirePerm(Perm.CLAIMS_MANAGE)
  @ApiOperation({
    summary: 'Void a desk receipt: it stays listed but leaves every total',
  })
  voidPayment(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: VoidBillPaymentDto,
  ) {
    return this.billPayments.void(a, id, dto);
  }
}
