import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { DeskPaymentMethod } from '../hospital/schemas/bill-payment.schema';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Taken at the desk. The amount is always the visit's own fee. */
export class VisitPaymentDto {
  @ApiProperty({ enum: ['cash', 'card', 'upi', 'ayuva_care_pay'] })
  @IsIn([
    DeskPaymentMethod.CASH,
    DeskPaymentMethod.CARD,
    DeskPaymentMethod.UPI,
    DeskPaymentMethod.AYUVA_CARE_PAY,
  ])
  method: DeskPaymentMethod;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  reference?: string;
}

export class DeskOptionsQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsMongoId() patientId?: string;
}

export class DeskTimesQueryDto {
  @ApiProperty({ example: '2026-12-07' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date: string;

  @ApiPropertyOptional() @IsOptional() @IsMongoId() memberId?: string;
}

export class DeskBookDto {
  @ApiProperty() @IsMongoId() patientId: string;

  @ApiPropertyOptional({ description: 'The doctor' })
  @IsOptional()
  @IsMongoId()
  memberId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  department?: string;

  @ApiPropertyOptional({
    description: 'Leave date and time out for a walk-in seen now',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^\d{2}:\d{2}$/)
  time?: string;

  @ApiProperty({ enum: ['new', 'follow_up'] })
  @IsIn(['new', 'follow_up'])
  visitType: 'new' | 'follow_up';

  @ApiPropertyOptional({ type: VisitPaymentDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => VisitPaymentDto)
  payment?: VisitPaymentDto;
}

export class CheckInDto {
  @ApiPropertyOptional() @IsOptional() @IsMongoId() memberId?: string;

  @ApiPropertyOptional({ type: VisitPaymentDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => VisitPaymentDto)
  payment?: VisitPaymentDto;
}

/** Outside these limits a number is a typing slip, not a reading. */
const Reading = (min: number, max: number) => (target: object, key: string) => {
  ApiPropertyOptional({ minimum: min, maximum: max })(target, key);
  IsOptional()(target, key);
  IsNumber()(target, key);
  Min(min)(target, key);
  Max(max)(target, key);
};

export class SaveVitalsDto {
  @Reading(30, 250) heightCm?: number;
  @Reading(0.3, 400) weightKg?: number;
  @Reading(40, 300) systolic?: number;
  @Reading(20, 200) diastolic?: number;
  @Reading(20, 300) pulse?: number;
  @Reading(30, 100) spo2?: number;
  @Reading(25, 45) tempC?: number;
  @Reading(10, 1500) sugar?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  complaint?: string;

  @ApiPropertyOptional({ description: 'Asked, and the patient reports none' })
  @IsOptional()
  @IsBoolean()
  noKnownAllergies?: boolean;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  newAllergies?: string[];
}
