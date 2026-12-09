import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SystemSettings, SystemSettingsSchema } from './schemas/system-settings.schema';
import { AdminSettingsService } from './admin-settings.service';
import { AdminDemoSeedService } from './admin-demo-seed.service';
import { AdminSettingsController } from './admin-settings.controller';
import { AuditLogModule } from '../../audit-log/audit-log.module';
import { User, UserSchema } from '../../core/users/schemas/user.schema';
import { Provider, ProviderSchema } from '../../core/providers/schemas/provider.schema';
import { HealthProfile, HealthProfileSchema } from '../../core/health-profile/schemas/health-profile.schema';
import { EmergencyContact, EmergencyContactSchema } from '../../core/health-profile/schemas/emergency-contact.schema';
import { PatientInsurance, PatientInsuranceSchema } from '../../core/insurance/patient-insurance.schema';
import { PartnerMember, PartnerMemberSchema } from '../../partner/staff/schemas/partner-member.schema';
import { Ward, WardSchema } from '../../partner/hospital/schemas/ward.schema';
import { PartnerAdmission, PartnerAdmissionSchema } from '../../partner/hospital/schemas/admission.schema';
import { LabCatalogItem, LabCatalogItemSchema } from '../../partner/lab/schemas/lab-catalog-item.schema';
import { PartnerLabOrder, PartnerLabOrderSchema } from '../../partner/lab/schemas/lab-order.schema';
import { StockItem, StockItemSchema } from '../../partner/hospital/schemas/stock-item.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SystemSettings.name, schema: SystemSettingsSchema },
      { name: User.name, schema: UserSchema },
      { name: Provider.name, schema: ProviderSchema },
      { name: HealthProfile.name, schema: HealthProfileSchema },
      { name: EmergencyContact.name, schema: EmergencyContactSchema },
      { name: PatientInsurance.name, schema: PatientInsuranceSchema },
      { name: PartnerMember.name, schema: PartnerMemberSchema },
      { name: Ward.name, schema: WardSchema },
      { name: PartnerAdmission.name, schema: PartnerAdmissionSchema },
      { name: LabCatalogItem.name, schema: LabCatalogItemSchema },
      { name: PartnerLabOrder.name, schema: PartnerLabOrderSchema },
      { name: StockItem.name, schema: StockItemSchema },
    ]),
    AuditLogModule,
  ],
  controllers: [AdminSettingsController],
  providers: [AdminSettingsService, AdminDemoSeedService],
  exports: [AdminSettingsService],
})
export class AdminSettingsModule {}
