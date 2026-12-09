import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CredentialDocType,
  ProviderCategory,
  ProviderStatus,
  WorkingDay,
} from '../../../core/providers/schemas/provider.schema';
import { ProviderLocationDto } from '../../../core/providers/dto/create-provider.dto';

/** Metadata only — the file itself is streamed from GET /admin/providers/:id/credentials/:docId/file. */
export class ProviderCredentialResponseDto {
  @ApiProperty({ example: '6718f0c8e2b1a2c3d4e5f6a7' })
  id: string;

  @ApiProperty({ enum: CredentialDocType })
  docType: CredentialDocType;

  @ApiProperty({ example: 'AYUVA-LIC-F6A7.pdf' })
  fileName: string;

  @ApiProperty({ example: 'application/pdf' })
  mimeType: string;

  @ApiPropertyOptional({ example: 482113 })
  sizeBytes?: number;

  @ApiProperty({ example: '2026-10-20T09:30:00.000Z' })
  uploadedAt: string;

  @ApiPropertyOptional({ enum: ['partner', 'admin'] })
  uploadedByRole?: 'partner' | 'admin';
}

export class AdminProviderScheduleResponseDto {
  @ApiProperty({ enum: WorkingDay, isArray: true })
  workingDays: WorkingDay[];

  @ApiProperty({ example: '09:00' })
  startTime: string;

  @ApiProperty({ example: '17:00' })
  endTime: string;

  @ApiProperty({ example: 30 })
  slotDurationMin: number;
}

export class AdminProviderBlockedDateResponseDto {
  @ApiProperty({ example: '2026-12-25' })
  date: string;

  @ApiProperty({ example: 'Public holiday' })
  reason: string;
}

export class AdminProviderResponseDto {
  @ApiProperty({ example: '64f0c8e2b1a2c3d4e5f6a7b8' })
  id: string;

  @ApiProperty({ example: 'Dr. Priya Menon' })
  name: string;

  @ApiProperty({ enum: ProviderCategory })
  type: ProviderCategory;

  @ApiProperty({ type: [String] })
  specialty: string[];

  @ApiProperty({ type: [ProviderLocationDto] })
  locations: ProviderLocationDto[];

  @ApiProperty({ type: [String] })
  languages: string[];

  @ApiProperty({ example: 4.9 })
  rating: number;

  @ApiProperty({ example: 30 })
  avgWaitMinutes: number;

  @ApiPropertyOptional({ example: 50 })
  consultationFee?: number;

  @ApiPropertyOptional({ example: 12 })
  platformFeePercent?: number;

  @ApiProperty({ enum: ProviderStatus })
  status: ProviderStatus;

  @ApiPropertyOptional({ example: 'https://cdn.ayuva.health/providers/p1.jpg' })
  profileImageUrl?: string;

  @ApiPropertyOptional() email?: string;
  @ApiPropertyOptional() phone?: string;
  @ApiPropertyOptional() registrationNumber?: string;
  @ApiPropertyOptional({ type: [String] }) qualifications?: string[];
  @ApiPropertyOptional() verificationNotes?: string;
  @ApiPropertyOptional({
    description: 'Set while the facility kill-switch is on',
  })
  lockedAt?: string;
  @ApiPropertyOptional() lockReason?: string;
  @ApiPropertyOptional() createdAt?: string;

  @ApiPropertyOptional({ type: AdminProviderScheduleResponseDto })
  schedule?: AdminProviderScheduleResponseDto;

  @ApiProperty({ type: [AdminProviderBlockedDateResponseDto] })
  blockedDates: AdminProviderBlockedDateResponseDto[];

  @ApiProperty({ type: [ProviderCredentialResponseDto] })
  credentials: ProviderCredentialResponseDto[];

  @ApiPropertyOptional() verifiedAt?: string;
  @ApiPropertyOptional() suspendedAt?: string;
  @ApiPropertyOptional() suspensionReason?: string;
  /** Verification queue only: minutes since it arrived, and whether it passed 15 minutes unaddressed. */
  waitingMin?: number;
  escalated?: boolean;
}
