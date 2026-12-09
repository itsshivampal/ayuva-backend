import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ConsentGuard } from '../../auth/guards/consent.guard';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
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
import { sendPdf } from '../hospital/send-pdf';
import { PartnerVisitsService } from './partner-visits.service';
import {
  CheckInDto,
  DeskBookDto,
  DeskOptionsQueryDto,
  DeskTimesQueryDto,
  SaveVitalsDto,
} from './visits.dto';

/** Outpatient visits: the front desk, the nurse's station and the doctor's queue. */
@ApiTags('Partner - Visits')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PartnerPermGuard)
@Roles(UserRole.PARTNER)
@Controller('partner/visits')
export class PartnerVisitsController {
  constructor(private readonly visits: PartnerVisitsService) {}

  @Get('desk')
  @RequirePerm(Perm.APPOINTMENTS_MANAGE)
  @ApiOperation({
    summary: 'Doctors with fee and queue, and what this patient has today',
  })
  options(@PartnerCtx() a: PartnerActor, @Query() q: DeskOptionsQueryDto) {
    return this.visits.deskOptions(a, q.patientId);
  }

  @Get('desk/times')
  @RequirePerm(Perm.APPOINTMENTS_MANAGE)
  times(@PartnerCtx() a: PartnerActor, @Query() q: DeskTimesQueryDto) {
    return this.visits.deskTimes(a, q.date, q.memberId);
  }

  @Post('desk')
  @RequirePerm(Perm.APPOINTMENTS_MANAGE)
  @ApiOperation({ summary: 'Book a visit, or take a walk-in now' })
  book(@PartnerCtx() a: PartnerActor, @Body() dto: DeskBookDto) {
    return this.visits.book(a, dto);
  }

  @Post(':id/check-in')
  @HttpCode(200)
  @RequirePerm(Perm.APPOINTMENTS_MANAGE)
  checkIn(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: CheckInDto,
  ) {
    return this.visits.checkIn(a, id, dto);
  }

  @Get(':id/vitals')
  @RequirePerm(Perm.RECORDS_VIEW)
  vitals(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.visits.vitals(a, id);
  }

  @Put(':id/vitals')
  @RequirePerm(Perm.RECORDS_VIEW)
  @ApiOperation({ summary: 'Record vitals and send the patient to the doctor' })
  saveVitals(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: SaveVitalsDto,
  ) {
    return this.visits.saveVitals(a, id, dto);
  }

  @Get(':id/file.pdf')
  @RequirePerm(Perm.RECORDS_VIEW)
  async pdf(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    sendPdf(res, await this.visits.visitFilePdf(a, id));
  }

  @Get(':id/token.pdf')
  @RequirePerm(Perm.APPOINTMENTS_VIEW)
  @ApiOperation({ summary: 'OPD Token & Walk-In Registration Slip' })
  async tokenPdf(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    sendPdf(res, await this.visits.tokenSlipPdf(a, id));
  }
}

/** Readings taken at the patient's visits, for their app. */
@ApiTags('Visits')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ConsentGuard)
@Controller('visits')
export class PatientVisitsController {
  constructor(private readonly visits: PartnerVisitsService) {}

  @Get('vitals')
  vitals(@CurrentUser() user: JwtPayload) {
    return this.visits.forPatient(user.sub);
  }
}
