import { PartnerPrintsService } from './partner-prints.service';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ConsentGuard } from '../../auth/guards/consent.guard';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UserRole } from '../../core/users/schemas/user.schema';
import {
  PartnerCtx,
  PartnerPermGuard,
  RequirePerm,
} from '../rbac/partner-perm.guard';
import type { PartnerActor } from '../rbac/partner-perm.guard';
import { Perm } from '../rbac/partner-permissions';
import {
  AddCaseEntryDto,
  DecideConsentDto,
  GiveOpinionDto,
  RecordMedicineUseDto,
  RequestConsentDto,
  RequestOpinionDto,
  SignConsentDto,
  StrikeEntryDto,
} from './dto/case-file.dto';
import { PartnerCaseFileService } from './partner-case-file.service';
import { PartnerChargesService } from './partner-charges.service';
import { PartnerConsentsService } from './partner-consents.service';
import { PartnerWardsService } from './partner-wards.service';
import { sendPdf } from './send-pdf';

/** Inpatient case file: one stay's record, consents and printing (hospitals). */
@ApiTags('Partner - Inpatient case file')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PartnerPermGuard)
@Roles(UserRole.PARTNER)
@Controller('partner')
export class PartnerCaseFileController {
  constructor(
    private readonly wards: PartnerWardsService,
    private readonly files: PartnerCaseFileService,
    private readonly consents: PartnerConsentsService,
    private readonly charges: PartnerChargesService,
    private readonly prints: PartnerPrintsService,
  ) {}

  @Get('wards/:id/handover.pdf')
  @RequirePerm(Perm.RECORDS_VIEW, Perm.WARDS_VIEW)
  async handover(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    sendPdf(res, await this.files.handover(a, id));
  }

  @Get('billing/payments/:id/receipt.pdf')
  @RequirePerm(Perm.BILLING_VIEW)
  @ApiOperation({ summary: 'A desk receipt, with its refunds' })
  async receipt(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    sendPdf(res, await this.prints.receipt(a, id));
  }

  @Get('billing/online-payments/:id/receipt.pdf')
  @RequirePerm(Perm.BILLING_VIEW)
  @ApiOperation({ summary: 'An online payment receipt or refund voucher' })
  async onlineReceipt(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    sendPdf(res, await this.prints.onlineReceipt(a, id));
  }

  @Get('lis/samples/:id/report.pdf')
  @RequirePerm(Perm.LIS_VIEW)
  async labReport(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    sendPdf(res, await this.prints.labReport(a, id));
  }

  @Get('admissions/:id')
  @RequirePerm(Perm.WARDS_VIEW)
  async admission(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    const admission = await this.wards.getAdmission(a, id);
    const bills = await this.charges.balances(a, [admission.id]);
    return { ...admission, billing: bills.get(admission.id) ?? null };
  }

  @Get('admissions/:id/file')
  @RequirePerm(Perm.WARDS_VIEW)
  @ApiOperation({
    summary:
      "The stay's record. Clinical parts are null for roles that may not see them.",
  })
  file(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.files.file(a, id);
  }

  @Get('admissions/:id/file.pdf')
  @RequirePerm(Perm.RECORDS_VIEW, Perm.WARDS_VIEW)
  @ApiOperation({ summary: 'The complete case file, ready to print' })
  async pdf(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    sendPdf(res, await this.files.pdf(a, id));
  }

  @Post('admissions/:id/entries')
  @RequirePerm(Perm.RECORDS_VIEW, Perm.WARDS_MANAGE)
  @ApiOperation({
    summary: 'Add a ward round, nurse handover, procedure or care note',
  })
  addEntry(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: AddCaseEntryDto,
  ) {
    return this.files.addEntry(a, id, dto);
  }

  @Post('case-entries/:id/strike')
  @HttpCode(200)
  @RequirePerm(Perm.RECORDS_VIEW, Perm.WARDS_MANAGE)
  @ApiOperation({
    summary: 'Strike out an entry you wrote (it stays readable)',
  })
  strike(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: StrikeEntryDto,
  ) {
    return this.files.strikeEntry(a, id, dto.reason);
  }

  @Post('admissions/:id/opinions')
  @RequirePerm(Perm.RECORDS_VIEW, Perm.WARDS_MANAGE)
  @ApiOperation({ summary: 'Ask a colleague for a specialist opinion' })
  requestOpinion(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: RequestOpinionDto,
  ) {
    return this.files.requestOpinion(a, id, dto);
  }

  @Post('case-entries/:id/opinion')
  @RequirePerm(Perm.CLINICAL_WRITE)
  giveOpinion(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: GiveOpinionDto,
  ) {
    return this.files.giveOpinion(a, id, dto);
  }

  @Post('admissions/:id/medicines')
  @RequirePerm(Perm.TELEMETRY_RECORD)
  @ApiOperation({
    summary:
      'Record a medicine given (or held, or refused) or a consumable used',
  })
  recordUse(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: RecordMedicineUseDto,
  ) {
    return this.files.recordUse(a, id, dto);
  }

  @Get('admissions/:id/home-medicines')
  @RequirePerm(Perm.RECORDS_VIEW)
  @ApiOperation({
    summary: "Medicines on the stay's signed prescriptions, to tick for home",
  })
  homeMedicines(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.files.homeMedicineOptions(a, id);
  }

  // ── Consent ───────────────────────────────────────────────────────────────

  @Get('consent-templates')
  @RequirePerm(Perm.WARDS_VIEW)
  templates() {
    return this.consents.templates();
  }

  @Get('admissions/:id/consents')
  @RequirePerm(Perm.WARDS_VIEW)
  listConsents(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.consents.list(a, id);
  }

  @Post('admissions/:id/consents')
  @RequirePerm(Perm.WARDS_MANAGE)
  @ApiOperation({
    summary:
      "Start a consent form: on the tablet, or sent to the patient's app",
  })
  requestConsent(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: RequestConsentDto,
  ) {
    return this.consents.request(a, id, dto);
  }

  @Post('consents/:id/sign')
  @HttpCode(200)
  @RequirePerm(Perm.WARDS_MANAGE)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 300 * 1024 },
    }),
  )
  signConsent(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: SignConsentDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.consents.signOnTablet(a, id, dto, file);
  }

  @Post('consents/:id/withdraw')
  @HttpCode(200)
  @RequirePerm(Perm.WARDS_MANAGE)
  withdrawConsent(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.consents.withdraw(a, id);
  }

  @Get('consents/:id/pdf')
  @RequirePerm(Perm.WARDS_VIEW)
  async consentPdf(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    sendPdf(res, await this.consents.pdf(a, id));
  }
}

/** Consent forms a hospital sent to the patient's app. */
@ApiTags('Consents')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ConsentGuard)
@Controller('consents')
export class PatientConsentsController {
  constructor(private readonly consents: PartnerConsentsService) {}

  @Get()
  list(@CurrentUser() user: JwtPayload) {
    return this.consents.forPatient(user.sub);
  }

  @Get(':id')
  one(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.consents.oneForPatient(user.sub, id);
  }

  @Post(':id/decision')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign (with your typed name) or decline' })
  decide(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: DecideConsentDto,
  ) {
    return this.consents.decide(user.sub, id, dto);
  }
}
