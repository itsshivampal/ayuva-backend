import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { BedStatus, WARD_TYPES, WardGender } from '../schemas/ward.schema';
import {
  ADMISSION_TYPES,
  type AdmissionType,
  DIETS,
  type Diet,
} from '../schemas/admission.schema';
import { ClaimStatus } from '../schemas/insurance-claim.schema';
import { DeskPaymentMethod } from '../schemas/bill-payment.schema';

export class CreateWardDto {
  @ApiProperty({ example: 'General Ward A' })
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  department?: string;
  @ApiPropertyOptional({ enum: WARD_TYPES })
  @IsOptional()
  @IsIn(WARD_TYPES)
  type?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  floor?: string;
  @ApiPropertyOptional({ enum: WardGender, default: WardGender.MIXED })
  @IsOptional()
  @IsEnum(WardGender)
  genderPolicy?: WardGender;
  @ApiProperty({ minimum: 1, maximum: 200, description: 'Total bed capacity' })
  @IsInt()
  @Min(1)
  @Max(200)
  bedCount: number;
  @ApiPropertyOptional({
    example: 'Ward-A-01',
    description:
      'Bed label prefix; a trailing number sets where numbering starts',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  bedPrefix?: string;
  @ApiPropertyOptional({
    description:
      'Charged per day to whoever occupies a bed here (0 or empty: no automatic bed charge)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  dailyRate?: number;
  @ApiPropertyOptional({ description: 'GST % on the bed charge' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(40)
  bedTaxPct?: number;
}

export class UpdateWardDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  department?: string;
  @ApiPropertyOptional({ enum: WARD_TYPES })
  @IsOptional()
  @IsIn(WARD_TYPES)
  type?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  floor?: string;
  @ApiPropertyOptional({ enum: WardGender })
  @IsOptional()
  @IsEnum(WardGender)
  genderPolicy?: WardGender;
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 300,
    description:
      'Total bed capacity. Raising it adds beds; lowering it removes free beds only.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(300)
  bedCapacity?: number;
  @ApiPropertyOptional({
    description: '0 stops the automatic bed charge for new stays',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  dailyRate?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(40)
  bedTaxPct?: number;
}

export class AddBedsDto {
  @ApiProperty({ minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  count: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(10)
  prefix?: string;
}

export class BedPositionDto {
  @ApiProperty() @IsMongoId() id: string;
  @ApiProperty({ minimum: 0, maximum: 29 })
  @IsInt()
  @Min(0)
  @Max(29)
  x: number;
  @ApiProperty({ minimum: 0, maximum: 199 })
  @IsInt()
  @Min(0)
  @Max(199)
  y: number;
}

export class SaveWardLayoutDto {
  @ApiProperty({ minimum: 1, maximum: 30, description: 'Floor plan width' })
  @IsInt()
  @Min(1)
  @Max(30)
  cols: number;

  @ApiProperty({
    type: [BedPositionDto],
    description: 'Positions per bed. Empty goes back to automatic placement.',
  })
  @IsArray()
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => BedPositionDto)
  beds: BedPositionDto[];
}

export class SetBedStatusDto {
  @ApiProperty({
    enum: [
      BedStatus.AVAILABLE,
      BedStatus.CLEANING,
      BedStatus.MAINTENANCE,
      BedStatus.RESERVED,
    ],
  })
  @IsIn([
    BedStatus.AVAILABLE,
    BedStatus.CLEANING,
    BedStatus.MAINTENANCE,
    BedStatus.RESERVED,
  ])
  status: BedStatus;
}

export class AdmissionDepositDto {
  @ApiProperty()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(10_000_000)
  amount: number;
  @ApiProperty({ enum: ['cash', 'card', 'upi', 'bank_transfer', 'cheque'] })
  @IsIn(['cash', 'card', 'upi', 'bank_transfer', 'cheque'])
  method: 'cash' | 'card' | 'upi' | 'bank_transfer' | 'cheque';
  @ApiPropertyOptional({ description: 'Card slip, UPI or cheque number' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  reference?: string;
}

export class AdmitDto {
  @ApiPropertyOptional({
    description: 'The emergency visit this admission ends',
  })
  @IsOptional()
  @IsMongoId()
  erVisitId?: string;
  @ApiPropertyOptional({
    description: 'The outpatient visit this admission starts from',
  })
  @IsOptional()
  @IsMongoId()
  appointmentId?: string;
  @ApiPropertyOptional({ description: 'Ayuva patient linked to this hospital' })
  @IsOptional()
  @IsMongoId()
  patientId?: string;
  @ApiPropertyOptional({ description: 'Required when no patientId (walk-in)' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  patientName?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  patientPhone?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(130) age?: number;
  @ApiPropertyOptional({ enum: ['female', 'male', 'other'] })
  @IsOptional()
  @IsIn(['female', 'male', 'other'])
  gender?: string;
  @ApiProperty() @IsMongoId() wardId: string;
  @ApiProperty() @IsMongoId() bedId: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  department?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() attendingMemberId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  expectedDischargeAt?: string;
  @ApiPropertyOptional({
    description: 'Walk-ins only; Ayuva patients have them on their record',
    example: 'Penicillin',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  allergies?: string;
  @ApiPropertyOptional({ enum: ADMISSION_TYPES, default: 'planned' })
  @IsOptional()
  @IsIn(ADMISSION_TYPES)
  admissionType?: AdmissionType;
  @ApiPropertyOptional({
    description: 'Medico-legal case: brought by, police station, MLC number',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  mlcDetails?: string;
  @ApiPropertyOptional({
    type: () => AdmissionDepositDto,
    description: 'Advance deposit taken at the desk (becomes a receipt)',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AdmissionDepositDto)
  deposit?: AdmissionDepositDto;
}

export class SetDietDto {
  @ApiProperty({ enum: DIETS })
  @IsIn(DIETS)
  type: Diet;
  @ApiPropertyOptional({ example: 'CT abdomen at 10 am' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  note?: string;
  @ApiPropertyOptional({ description: 'Fasting until' })
  @IsOptional()
  @IsISO8601()
  until?: string;
}

export class TransferDto {
  @ApiProperty() @IsMongoId() wardId: string;
  @ApiProperty() @IsMongoId() bedId: string;
  @ApiPropertyOptional({
    enum: ['female', 'male', 'other'],
    description:
      'Records the gender when the admission has none (male/female wards need it)',
  })
  @IsOptional()
  @IsIn(['female', 'male', 'other'])
  gender?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  department?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() attendingMemberId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class DischargeDto {
  @ApiProperty({ enum: ['routine', 'lama', 'referred', 'deceased'] })
  @IsIn(['routine', 'lama', 'referred', 'deceased'])
  type: string;
  @ApiPropertyOptional({
    description:
      'Left against advice: the patient or relative who accepted the risk',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  signedBy?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  note?: string;

  @ApiPropertyOptional({
    description:
      "Send the discharge summary PDF to the patient's vault (linked patients only)",
  })
  @IsOptional()
  @IsBoolean()
  sendSummary?: boolean;

  @ApiPropertyOptional({
    type: [String],
    description:
      "Keys from GET /admissions/:id/home-medicines: printed on the summary and added to the patient's app",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @IsString({ each: true })
  homeMedicines?: string[];

  @ApiProperty({
    description:
      'A person must confirm the discharge. Any AI length-of-stay forecast is only a cue and never releases the pipeline to pharmacy and billing by itself.',
  })
  @IsBoolean()
  approveRelease: boolean;
}

export class AdmissionsQueryDto {
  @ApiPropertyOptional({ enum: ['admitted', 'discharged'] })
  @IsOptional()
  @IsIn(['admitted', 'discharged'])
  status?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() wardId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) q?: string;
}

export class CreateClaimDto {
  @ApiPropertyOptional() @IsOptional() @IsMongoId() patientId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  patientName?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() admissionId?: string;
  @ApiProperty({ example: 'Star Health', description: 'Insurer (payer)' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  payer: string;
  @ApiPropertyOptional({
    example: 'Medi Assist',
    description: 'Third-party administrator handling the claim, if any',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  tpaName?: string;
  @ApiPropertyOptional({
    description: 'Pre-authorisation reference from the TPA / insurer',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  preAuthId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  policyNumber?: string;
  @ApiPropertyOptional({ enum: ['cashless', 'reimbursement'] })
  @IsOptional()
  @IsIn(['cashless', 'reimbursement'])
  claimType?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  department?: string;
  @ApiProperty() @IsNumber() @Min(0) amountClaimed: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class UpdateClaimDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  payer?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  tpaName?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  preAuthId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  policyNumber?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  payerClaimRef?: string;
  @ApiPropertyOptional({ enum: ['cashless', 'reimbursement'] })
  @IsOptional()
  @IsIn(['cashless', 'reimbursement'])
  claimType?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  department?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  amountClaimed?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class ClaimStageDto {
  @ApiProperty({ enum: ['enhancement', 'final'] })
  @IsIn(['enhancement', 'final'])
  stage: 'enhancement' | 'final';

  @ApiProperty({ description: 'The new total asked of the insurer' })
  @IsNumber()
  @Min(1)
  amountClaimed: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ClaimReplyDto {
  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  note: string;
}

export class RefundDto {
  @ApiProperty() @IsNumber() @Min(0.01) amount: number;
  @ApiProperty({ enum: ['cash', 'card', 'upi', 'bank_transfer', 'ayuva_care_pay'] })
  @IsIn(['cash', 'card', 'upi', 'bank_transfer', 'ayuva_care_pay'])
  method: DeskPaymentMethod;
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(300) reason: string;
  @ApiPropertyOptional({ enum: ['wallet', 'original'] })
  @IsOptional()
  @IsIn(['wallet', 'original'])
  destination?: 'wallet' | 'original';
}

export class ClaimStatusDto {
  @ApiProperty({ enum: ClaimStatus }) @IsEnum(ClaimStatus) status: ClaimStatus;
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  amountApproved?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  amountSettled?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  payerClaimRef?: string;
  @ApiPropertyOptional({
    description: 'Pre-authorisation reference, usually given on approval',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  preAuthId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class ClaimsQueryDto {
  @ApiPropertyOptional({ enum: ClaimStatus })
  @IsOptional()
  @IsEnum(ClaimStatus)
  status?: ClaimStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) q?: string;
}

export class BillPaymentPartDto {
  @ApiProperty({ enum: DeskPaymentMethod })
  @IsEnum(DeskPaymentMethod)
  method: DeskPaymentMethod;
  @ApiProperty({ example: 5000 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(10_000_000)
  amount: number;
  @ApiPropertyOptional({ description: 'Card slip, UPI or cheque reference' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  reference?: string;
  @ApiPropertyOptional({
    description: 'Insurance claim this share is billed to',
  })
  @IsOptional()
  @IsMongoId()
  claimId?: string;
}

/** A bill settled at the billing desk, possibly through several payment methods. */
export class RecordBillPaymentDto {
  @ApiPropertyOptional() @IsOptional() @IsMongoId() admissionId?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() patientId?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() memberId?: string;
  @ApiPropertyOptional({
    description: 'Required without an admission or patient',
  })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  patientName?: string;
  @ApiPropertyOptional({ example: 'Final IPD bill' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
  @ApiProperty({
    type: [BillPaymentPartDto],
    description: 'One entry per payment method',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => BillPaymentPartDto)
  parts: BillPaymentPartDto[];
}

export class VoidBillPaymentDto {
  @ApiProperty({ example: 'Entered against the wrong patient' })
  @IsString()
  @MinLength(5)
  @MaxLength(300)
  reason: string;
}

/** Extra staff for a busy window picked from Busy hours or a shift suggestion. */
export class AllocateShiftDto {
  @ApiProperty({ description: '0 is Monday' })
  @IsInt()
  @Min(0)
  @Max(6)
  weekday: number;

  @ApiProperty({ example: '09:00' })
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'start must be HH:mm' })
  start: string;

  @ApiProperty({ example: '12:00' })
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, {
    message: 'end must be HH:mm',
  })
  end: string;

  @ApiProperty({ minimum: 1, maximum: 10 })
  @IsInt()
  @Min(1)
  @Max(10)
  count: number;
}

export class AnalyticsQueryDto {
  @ApiPropertyOptional({ default: 30, minimum: 7, maximum: 365 })
  @IsOptional()
  @Transform(({ value }) => (value === undefined ? undefined : Number(value)))
  @IsInt()
  @Min(7)
  @Max(365)
  days?: number;
}
