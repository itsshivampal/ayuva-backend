import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { DeskPaymentMethod } from '../../hospital/schemas/bill-payment.schema';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  NotEquals,
  ValidateNested,
} from 'class-validator';

const toBool = ({ value }: { value: unknown }) =>
  value === undefined
    ? undefined
    : value === true || value === 'true' || value === '1';

import { SAMPLE_STAGES, STATION_STAGES } from '../sample-tracking';
import {
  SUPPLIER_PHONE,
  SUPPLIER_PHONE_MESSAGE,
} from '../../hospital/dto/stores.dto';

export class LabParameterDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(80) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) unit?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber() refLow?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() refHigh?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  refText?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber() criticalLow?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() criticalHigh?: number;
}

export class CreateCatalogItemDto {
  @ApiProperty({ example: 'CBC' })
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9-]{0,23}$/, {
    message: 'code: letters, digits and dashes (max 24)',
  })
  code: string;

  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) name: string;
  @ApiProperty({ example: 'Haematology' })
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  category: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  sampleType?: string;
  @ApiProperty() @IsNumber() @Min(0) price: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) mrp?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) tatHours?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() homeCollection?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() fastingRequired?: boolean;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  preparation?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isPackage?: boolean;

  @ApiPropertyOptional({
    type: [String],
    description: 'Catalogue item ids bundled in a package',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsMongoId({ each: true })
  includes?: string[];

  @ApiPropertyOptional({ type: [LabParameterDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => LabParameterDto)
  parameters?: LabParameterDto[];

  @ApiPropertyOptional({ type: () => [TestConsumptionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => TestConsumptionDto)
  consumes?: TestConsumptionDto[];

  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

/** Reagent / consumable used per run of a test. */
export class TestConsumptionDto {
  @ApiProperty() @IsMongoId() itemId: string;
  @ApiProperty({ example: 1 })
  @IsNumber()
  @Min(0.001)
  @Max(1000)
  quantity: number;
}

export class UpdateCatalogItemDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  category?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  sampleType?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) price?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) mrp?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) tatHours?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() homeCollection?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() fastingRequired?: boolean;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  preparation?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isPackage?: boolean;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsMongoId({ each: true })
  includes?: string[];

  @ApiPropertyOptional({ type: [LabParameterDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => LabParameterDto)
  parameters?: LabParameterDto[];

  @ApiPropertyOptional({ type: () => [TestConsumptionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => TestConsumptionDto)
  consumes?: TestConsumptionDto[];

  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

export class CatalogQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) q?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  active?: boolean;
}

export class CreateInventoryItemDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) sku?: string;

  @ApiProperty({ enum: ['reagent', 'consumable', 'kit', 'equipment'] })
  @IsIn(['reagent', 'consumable', 'kit', 'equipment'])
  category: string;

  @ApiProperty({ example: 'vials' })
  @IsString()
  @MinLength(1)
  @MaxLength(30)
  unit: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) quantity?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  reorderLevel?: number;
  @ApiPropertyOptional() @IsOptional() @IsISO8601() expiryDate?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  lotNumber?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  supplier?: string;
  @ApiPropertyOptional({ example: '+919812345678' })
  @IsOptional()
  @Matches(SUPPLIER_PHONE, { message: SUPPLIER_PHONE_MESSAGE })
  supplierWhatsapp?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  location?: string;
}

export class UpdateInventoryItemDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) sku?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsIn(['reagent', 'consumable', 'kit', 'equipment'])
  category?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(30)
  unit?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  reorderLevel?: number;
  @ApiPropertyOptional() @IsOptional() @IsISO8601() expiryDate?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  lotNumber?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  supplier?: string;
  @ApiPropertyOptional({ description: '"" clears it' })
  @IsOptional()
  @Matches(SUPPLIER_PHONE, { message: SUPPLIER_PHONE_MESSAGE })
  supplierWhatsapp?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  location?: string;
}

export class AdjustStockDto {
  @ApiProperty({ description: 'Positive to add stock, negative to consume' })
  @IsNumber()
  @NotEquals(0)
  delta: number;

  @ApiProperty({ enum: ['received', 'used', 'expired', 'adjustment'] })
  @IsIn(['received', 'used', 'expired', 'adjustment'])
  reason: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class LabPaymentDto {
  @ApiProperty({ enum: ['cash', 'card', 'upi', 'insurance', 'ayuva_care_pay'] })
  @IsIn([
    DeskPaymentMethod.CASH,
    DeskPaymentMethod.CARD,
    DeskPaymentMethod.UPI,
    DeskPaymentMethod.INSURANCE,
    DeskPaymentMethod.AYUVA_CARE_PAY,
  ])
  method: DeskPaymentMethod;

  @ApiPropertyOptional({ description: 'Card slip or UPI number' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  reference?: string;

  @ApiPropertyOptional({ enum: ['amount', 'percent'] })
  @IsOptional()
  @IsIn(['amount', 'percent'])
  discountType?: 'amount' | 'percent';

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  discountValue?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(40)
  gstPct?: number;
}

export class CreateLabOrderDto {
  @ApiProperty() @IsMongoId() patientId: string;

  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @IsMongoId({ each: true })
  testIds: string[];

  @ApiPropertyOptional({ enum: ['lab', 'home'] })
  @IsOptional()
  @IsIn(['lab', 'home'])
  collectionType?: 'lab' | 'home';
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(400)
  address?: string;
  @ApiPropertyOptional() @IsOptional() @IsISO8601() scheduledAt?: string;
  @ApiPropertyOptional({ enum: ['routine', 'urgent', 'stat'] })
  @IsOptional()
  @IsIn(['routine', 'urgent', 'stat'])
  priority?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() appointmentId?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() technicianMemberId?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() collectorMemberId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @ApiPropertyOptional({ enum: ['amount', 'percent'] })
  @IsOptional()
  @IsIn(['amount', 'percent'])
  discountType?: 'amount' | 'percent';

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  discountValue?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(40)
  gstPct?: number;

  @ApiPropertyOptional({ type: LabPaymentDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LabPaymentDto)
  payment?: LabPaymentDto;
}

export class UpdateLabOrderDto {
  @ApiPropertyOptional({ nullable: true, description: 'null to unassign' })
  @IsOptional()
  @IsMongoId()
  technicianMemberId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'null to unassign' })
  @IsOptional()
  @IsMongoId()
  collectorMemberId?: string | null;

  @ApiPropertyOptional({ enum: ['routine', 'urgent', 'stat'] })
  @IsOptional()
  @IsIn(['routine', 'urgent', 'stat'])
  priority?: string;
  @ApiPropertyOptional({ enum: ['lab', 'home'] })
  @IsOptional()
  @IsIn(['lab', 'home'])
  collectionType?: 'lab' | 'home';
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(400)
  address?: string;
  @ApiPropertyOptional() @IsOptional() @IsISO8601() scheduledAt?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @ApiPropertyOptional({
    description: 'Link to the study in an external PACS viewer',
  })
  @IsOptional()
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true })
  pacsUrl?: string;

  @ApiPropertyOptional({ enum: ['unpaid', 'paid', 'waived'] })
  @IsOptional()
  @IsIn(['unpaid', 'paid', 'waived'])
  paymentStatus?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  paymentMethod?: string;
}

export class AdvanceLabOrderDto {
  @ApiProperty({
    enum: ['sample_collected', 'processing', 'report_ready', 'cancelled'],
  })
  @IsIn(['sample_collected', 'processing', 'report_ready', 'cancelled'])
  status: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class LabOrdersQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  status?: string;
  @ApiPropertyOptional({ description: "'me' or a member id" })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  assigned?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) q?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() patientId?: string;

  @ApiPropertyOptional({ enum: ['unpaid'] })
  @IsOptional()
  @IsIn(['unpaid'])
  payment?: 'unpaid';
}

export class ResultValueDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(80) name: string;
  @ApiProperty() @IsString() @MaxLength(4000) value: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) unit?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber() refLow?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() refHigh?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  refText?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber() criticalLow?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() criticalHigh?: number;

  @ApiPropertyOptional({
    description:
      'Ignored — flags are always recomputed from the ranges on save',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  flag?: string;
}

export class ResultTestDto {
  @ApiPropertyOptional() @IsOptional() @IsMongoId() testId?: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(120) name: string;

  @ApiProperty({ type: [ResultValueDto] })
  @IsArray()
  @ArrayMaxSize(80)
  @ValidateNested({ each: true })
  @Type(() => ResultValueDto)
  values: ResultValueDto[];
}

export class SaveResultDto {
  @ApiProperty({ type: [ResultTestDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => ResultTestDto)
  tests: ResultTestDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  comments?: string;

  @ApiPropertyOptional({
    description:
      'Why an already-entered result is being changed — required when a save overrides one',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  overrideReason?: string;
}

/** A measurement drawn, changed or removed in the viewer, for the audit trail. */
export class ImagingMeasurementDto {
  @ApiProperty({ enum: ['added', 'modified', 'removed'] })
  @IsIn(['added', 'modified', 'removed'])
  action: 'added' | 'modified' | 'removed';

  @ApiProperty({ example: 'Length' })
  @IsString()
  @MaxLength(60)
  tool: string;

  @ApiPropertyOptional({ example: '12.3 mm' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  value?: string;
}

export class SynthesisMeasurementDto {
  @ApiProperty({ example: 'Length' }) @IsString() @MaxLength(60) tool: string;
  @ApiProperty({ example: '23.4 mm' })
  @IsString()
  @MaxLength(120)
  value: string;
}

/** Measurements currently drawn on the study, to read alongside the lab results. */
export class ImagingSynthesisDto {
  @ApiPropertyOptional({ type: [SynthesisMeasurementDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => SynthesisMeasurementDto)
  measurements?: SynthesisMeasurementDto[];
}

/** Imaging files to take off an order together (e.g. a whole series). */
export class RemoveImagingDto {
  @ApiProperty({ type: [String], description: 'Imaging file ids to remove' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @IsMongoId({ each: true })
  fileIds: string[];
}

/** A sample tube's barcode, from a scanner or typed in. */
export class ScanSampleDto {
  @ApiProperty({ example: 'VL00012345' })
  @IsString()
  @Matches(/^[A-Za-z0-9._-]{3,40}$/, {
    message: 'barcode: 3–40 letters, digits, dots, dashes or underscores',
  })
  barcode: string;
}

/** The lab told someone (usually the ordering doctor) about a critical value. */
export class CriticalCalloutDto {
  @ApiProperty({ example: 'Dr. Kabir Rao' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  notifiedName: string;

  @ApiProperty({ enum: ['phone', 'in_person', 'message', 'other'] })
  @IsIn(['phone', 'in_person', 'message', 'other'])
  method: string;

  @ApiPropertyOptional({ description: 'They repeated the value back' })
  @IsOptional()
  @IsBoolean()
  readBack?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** Multipart fields sent with an uploaded report file. */
export class UploadReportDto {
  @ApiPropertyOptional({
    description: 'Mark the report as containing a critical value',
  })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  critical?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comments?: string;
}

export class ReleaseResultDto {
  @ApiPropertyOptional({
    description:
      'Confirms the delta / contamination checks were reviewed; required when any are flagged',
  })
  @IsOptional()
  @IsBoolean()
  acknowledgeChecks?: boolean;

  @ApiPropertyOptional({
    description:
      'What was done about a possible contamination (required when one is flagged)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  checksNote?: string;

  @ApiPropertyOptional({
    description:
      'Clinical rationale for releasing while a rejected QC run is unreviewed (required then)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  overrideRationale?: string;

  @ApiPropertyOptional({
    description:
      "The signer's password, re-entered to confirm an override of a QC hold",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  verificationPassword?: string;
}

export class TrackScanDto {
  @ApiProperty({ example: 'LAB-20261105-A1B2-1' })
  @IsString()
  @Matches(/^[A-Za-z0-9._-]{3,40}$/, {
    message: 'barcode: 3–40 letters, digits, dots, dashes or underscores',
  })
  barcode: string;

  @ApiProperty({ enum: STATION_STAGES })
  @IsIn(STATION_STAGES)
  stage: string;

  @ApiPropertyOptional({
    description: 'Why a vial is rejected (required then)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;

  @ApiPropertyOptional({
    description:
      'When the scan happened, for scans saved on the device while offline (within 12 hours)',
  })
  @IsOptional()
  @IsISO8601()
  at?: string;
}

export class PrintLabelsDto {
  @ApiPropertyOptional({
    type: [String],
    description:
      'Sample types to label (one vial each); default: one per sample type the tests need. [] reprints existing labels.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  sampleTypes?: string[];
}

export class SampleBoardQueryDto {
  @ApiPropertyOptional({ enum: ['open', ...SAMPLE_STAGES] })
  @IsOptional()
  @IsIn(['open', ...SAMPLE_STAGES])
  stage?: string;
}
