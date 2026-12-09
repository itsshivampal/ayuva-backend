import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import * as bcrypt from 'bcryptjs';
import { Model, Types } from 'mongoose';
import {
  CURRENT_CONSENT_VERSION,
  User,
  UserDocument,
  UserRole,
  UserStatus,
} from '../../core/users/schemas/user.schema';
import {
  Provider,
  ProviderCategory,
  ProviderDocument,
  ProviderStatus,
} from '../../core/providers/schemas/provider.schema';
import {
  HealthProfile,
  HealthProfileDocument,
} from '../../core/health-profile/schemas/health-profile.schema';
import {
  EmergencyContact,
  EmergencyContactDocument,
} from '../../core/health-profile/schemas/emergency-contact.schema';
import {
  PatientInsurance,
  PatientInsuranceDocument,
} from '../../core/insurance/patient-insurance.schema';
import {
  PartnerMember,
  PartnerMemberDocument,
  MemberStatus,
} from '../../partner/staff/schemas/partner-member.schema';
import { StaffRole } from '../../partner/rbac/partner-permissions';
import {
  BedStatus,
  Ward,
  WardDocument,
  WardGender,
} from '../../partner/hospital/schemas/ward.schema';
import {
  AdmissionDocument,
  AdmissionStatus,
  PartnerAdmission,
} from '../../partner/hospital/schemas/admission.schema';
import {
  LabCatalogItem,
  LabCatalogItemDocument,
} from '../../partner/lab/schemas/lab-catalog-item.schema';
import {
  LabOrderDocument,
  LabOrderStatus,
  PartnerLabOrder,
} from '../../partner/lab/schemas/lab-order.schema';
import { STARTER_CATALOG } from '../../partner/lab/lab-starter-catalog';
import {
  StockItem,
  StockItemDocument,
  StoreKind,
} from '../../partner/hospital/schemas/stock-item.schema';
import {
  SystemSettings,
  SystemSettingsDocument,
} from './schemas/system-settings.schema';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AuditAction } from '../../audit-log/schemas/audit-log.schema';

const DEMO_EMAILS = {
  patient: 'demo.patient@ayuva.health',
  hospitalOwner: 'demo.hospital@ayuva.health',
  clinicOwner: 'demo.clinic@ayuva.health',
  labOwner: 'demo.lab@ayuva.health',
};

const DEMO_PROVIDER_NAMES = [
  'Ayuva Multispeciality Demo Hospital',
  'Dr. Kavitha Rao Clinic (Demo)',
  'Orange Diagnostics Demo Centre',
];

@Injectable()
export class AdminDemoSeedService {
  constructor(
    @InjectModel(SystemSettings.name)
    private readonly settingsModel: Model<SystemSettingsDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Provider.name)
    private readonly providerModel: Model<ProviderDocument>,
    @InjectModel(HealthProfile.name)
    private readonly healthProfileModel: Model<HealthProfileDocument>,
    @InjectModel(EmergencyContact.name)
    private readonly emergencyContactModel: Model<EmergencyContactDocument>,
    @InjectModel(PatientInsurance.name)
    private readonly insuranceModel: Model<PatientInsuranceDocument>,
    @InjectModel(PartnerMember.name)
    private readonly memberModel: Model<PartnerMemberDocument>,
    @InjectModel(Ward.name)
    private readonly wardModel: Model<WardDocument>,
    @InjectModel(PartnerAdmission.name)
    private readonly admissionModel: Model<AdmissionDocument>,
    @InjectModel(LabCatalogItem.name)
    private readonly labCatalogModel: Model<LabCatalogItemDocument>,
    @InjectModel(PartnerLabOrder.name)
    private readonly labOrderModel: Model<LabOrderDocument>,
    @InjectModel(StockItem.name)
    private readonly stockModel: Model<StockItemDocument>,
    private readonly auditLogService: AuditLogService,
  ) {}

  /** Toggle client-demo data on or off idempotently without touching live records. */
  async setDemoData(enabled: boolean, actorId: string) {
    if (enabled) {
      const summary = await this.seed();
      const now = new Date();
      await this.settingsModel
        .updateOne(
          {},
          { $set: { demoDataEnabled: true, demoSeededAt: now } },
          { upsert: true },
        )
        .exec();
      await this.auditLogService.record({
        actorId,
        action: AuditAction.ADMIN_USER_UPDATE,
        targetType: 'SystemSettings',
        metadata: { action: 'demo_data_seeded', summary },
      });
      return {
        demoDataEnabled: true,
        demoSeededAt: now.toISOString(),
        summary,
      };
    }

    const removed = await this.clear();
    await this.settingsModel
      .updateOne(
        {},
        { $set: { demoDataEnabled: false } },
        { upsert: true },
      )
      .exec();
    await this.auditLogService.record({
      actorId,
      action: AuditAction.ADMIN_USER_UPDATE,
      targetType: 'SystemSettings',
      metadata: { action: 'demo_data_cleared', removed },
    });
    return { demoDataEnabled: false, removed };
  }

  private async seed() {
    const hash = await bcrypt.hash('Demo@1234', 10);
    const consent = {
      termsAccepted: true,
      privacyAccepted: true,
      healthDataProcessingAccepted: true,
      version: CURRENT_CONSENT_VERSION,
      acceptedAt: new Date(),
    };

    const patient = await this.ensureUser({
      email: DEMO_EMAILS.patient,
      fullName: 'Arjun Sharma (Demo)',
      role: UserRole.PATIENT,
      passwordHash: hash,
      consent,
      medicalWalletBalance: 5000,
    });

    await this.healthProfileModel
      .updateOne(
        { userId: patient._id },
        {
          $setOnInsert: {
            userId: patient._id,
            age: 38,
            gender: 'Male',
            bloodGroup: 'O+',
            conditions: ['Hypertension'],
            allergies: ['Penicillin', 'Sulfa'],
          },
        },
        { upsert: true },
      )
      .exec();

    const hasIce = await this.emergencyContactModel.exists({ userId: patient._id });
    if (!hasIce) {
      await this.emergencyContactModel.create({
        userId: patient._id,
        name: 'Meera Sharma',
        phone: '+91 98450 11223',
      });
    }

    await this.insuranceModel
      .updateOne(
        { userId: patient._id },
        {
          $setOnInsert: {
            userId: patient._id,
            insurer: 'Star Health Assurance',
            tpa: 'Medi Assist TPA',
            policyNumber: 'POL-DEMO-8821',
            memberId: 'MEM-DEMO-4410',
          },
        },
        { upsert: true },
      )
      .exec();

    const hospitalUser = await this.ensureUser({
      email: DEMO_EMAILS.hospitalOwner,
      fullName: 'Dr. Ramesh Kulkarni',
      role: UserRole.PARTNER,
      passwordHash: hash,
      consent,
    });
    const hospital = await this.ensureProvider({
      name: DEMO_PROVIDER_NAMES[0],
      type: ProviderCategory.HOSPITAL,
      specialty: ['General Medicine', 'Cardiology', 'Orthopaedics'],
      locations: [{ label: 'Indiranagar Campus', address: '100 Feet Road, Indiranagar, Bengaluru 560038' }],
      languages: ['English', 'Hindi', 'Kannada'],
      ownerUserId: hospitalUser._id,
      platformFeePercent: 12,
      consultationFee: 750,
      departments: ['General Medicine', 'Cardiology', 'Emergency', 'ICU'],
      registrationNumber: 'KA-HOSP-DEMO-01',
    });
    await this.ensureMember(hospital._id, hospitalUser._id, 'Dr. Ramesh Kulkarni', DEMO_EMAILS.hospitalOwner, StaffRole.ADMIN);

    const clinicUser = await this.ensureUser({
      email: DEMO_EMAILS.clinicOwner,
      fullName: 'Dr. Kavitha Rao',
      role: UserRole.PARTNER,
      passwordHash: hash,
      consent,
    });
    const clinic = await this.ensureProvider({
      name: DEMO_PROVIDER_NAMES[1],
      type: ProviderCategory.SPECIALIST,
      specialty: ['Internal Medicine'],
      locations: [{ label: 'Jayanagar Clinic', address: '4th Block, Jayanagar, Bengaluru 560011' }],
      languages: ['English', 'Kannada'],
      ownerUserId: clinicUser._id,
      platformFeePercent: 10,
      consultationFee: 600,
      registrationNumber: 'KMC-DEMO-90421',
    });
    await this.ensureMember(clinic._id, clinicUser._id, 'Dr. Kavitha Rao', DEMO_EMAILS.clinicOwner, StaffRole.ADMIN);

    const labUser = await this.ensureUser({
      email: DEMO_EMAILS.labOwner,
      fullName: 'Dr. Anand Verma (Pathology)',
      role: UserRole.PARTNER,
      passwordHash: hash,
      consent,
    });
    const lab = await this.ensureProvider({
      name: DEMO_PROVIDER_NAMES[2],
      type: ProviderCategory.DIAGNOSTIC,
      specialty: ['Pathology', 'Radiology'],
      locations: [{ label: 'Koramangala Hub', address: '80 Feet Road, Koramangala, Bengaluru 560034' }],
      languages: ['English', 'Hindi'],
      ownerUserId: labUser._id,
      platformFeePercent: 15,
      registrationNumber: 'NABL-MC-DEMO-302',
    });
    await this.ensureMember(lab._id, labUser._id, 'Dr. Anand Verma (Pathology)', DEMO_EMAILS.labOwner, StaffRole.ADMIN);

    // Hospital Wards & Sample Admission
    let ward = await this.wardModel.findOne({ providerId: hospital._id, name: 'General Ward A' }).exec();
    if (!ward) {
      ward = await this.wardModel.create({
        providerId: hospital._id,
        name: 'General Ward A',
        department: 'General Medicine',
        type: 'general',
        floor: '2nd Floor',
        genderPolicy: WardGender.MIXED,
        dailyRate: 2500,
        bedTaxPct: 5,
        beds: [
          { label: 'G-101', status: BedStatus.OCCUPIED },
          { label: 'G-102', status: BedStatus.AVAILABLE },
          { label: 'G-103', status: BedStatus.CLEANING },
        ],
      });
    }
    const existingAdm = await this.admissionModel.findOne({ admissionNo: 'ADM-DEMO-001' }).exec();
    if (!existingAdm && ward.beds[0]) {
      const adm = await this.admissionModel.create({
        admissionNo: 'ADM-DEMO-001',
        providerId: hospital._id,
        patientId: patient._id,
        patientName: patient.fullName,
        patientPhone: '+91 98450 11220',
        age: 38,
        gender: 'Male',
        wardId: ward._id,
        wardName: ward.name,
        bedId: ward.beds[0]._id,
        bedLabel: ward.beds[0].label,
        department: 'General Medicine',
        attendingName: 'Dr. Ramesh Kulkarni',
        reason: 'Acute febrile illness for evaluation',
        status: AdmissionStatus.ADMITTED,
        admittedAt: new Date(Date.now() - 36 * 3600 * 1000),
        stay: [
          {
            from: new Date(Date.now() - 36 * 3600 * 1000),
            wardName: ward.name,
            bedLabel: ward.beds[0].label,
            dailyRate: ward.dailyRate ?? 2500,
            taxPct: ward.bedTaxPct ?? 5,
          },
        ],
      });
      ward.beds[0].admissionId = adm._id;
      await ward.save();
    }

    // Pharmacy sample stock
    const hasStock = await this.stockModel.exists({ providerId: hospital._id });
    if (!hasStock) {
      await this.stockModel.create({
        providerId: hospital._id,
        store: StoreKind.PHARMACY,
        name: 'Paracetamol 650 mg Tablet',
        genericName: 'Acetaminophen',
        form: 'Tablet',
        strength: '650 mg',
        schedule: 'otc',
        taxPct: 12,
        quantity: 120,
        reorderLevel: 30,
        unit: 'tablet',
        batches: [
          {
            batchNo: 'DEMO-PCM-01',
            expiryDate: new Date(Date.now() + 365 * 86400 * 1000),
            quantity: 120,
            unitCost: 1.5,
            mrp: 3.0,
            supplier: 'Ayuva Pharma Demo',
            receivedAt: new Date(),
          },
        ],
      });
    }

    // Diagnostic starter catalog & sample order
    let cbc = await this.labCatalogModel.findOne({ providerId: lab._id, code: 'CBC' }).exec();
    if (!cbc) {
      const sampleTests = STARTER_CATALOG.slice(0, 6);
      const created = await this.labCatalogModel.insertMany(
        sampleTests.map((t) => ({
          providerId: lab._id,
          code: t.code,
          name: t.name,
          category: t.category,
          sampleType: t.sampleType,
          price: t.price,
          tatHours: t.tatHours,
          homeCollection: t.homeCollection,
          fastingRequired: t.fastingRequired,
          preparation: t.preparation,
          parameters: t.parameters,
          active: true,
        })),
      );
      cbc = created[0] as unknown as typeof cbc;
    }

    if (cbc && !(await this.labOrderModel.exists({ orderNo: 'LAB-DEMO-001' }))) {
      await this.labOrderModel.create({
        orderNo: 'LAB-DEMO-001',
        providerId: lab._id,
        patientId: patient._id,
        patientName: patient.fullName,
        items: [
          {
            testId: cbc._id,
            code: cbc.code,
            name: cbc.name,
            category: cbc.category,
            price: cbc.price,
            sampleType: cbc.sampleType,
            tatHours: cbc.tatHours,
          },
        ],
        total: cbc.price,
        source: 'walk_in',
        status: LabOrderStatus.ORDERED,
        payment: { status: 'unpaid' },
        notes: 'Demo walk-in order',
      });
    }

    return {
      providers: 3,
      patient: patient.email,
      wards: 1,
      labTests: 6,
    };
  }

  private async clear() {
    const demoProviders = await this.providerModel
      .find({ name: { $in: DEMO_PROVIDER_NAMES } })
      .select('_id')
      .lean()
      .exec();
    const providerIds = demoProviders.map((p) => p._id);
    const demoUsers = await this.userModel
      .find({ email: { $in: Object.values(DEMO_EMAILS) } })
      .select('_id')
      .lean()
      .exec();
    const userIds = demoUsers.map((u) => u._id);

    if (providerIds.length) {
      await Promise.all([
        this.admissionModel.deleteMany({ providerId: { $in: providerIds } }).exec(),
        this.wardModel.deleteMany({ providerId: { $in: providerIds } }).exec(),
        this.labOrderModel.deleteMany({ providerId: { $in: providerIds } }).exec(),
        this.labCatalogModel.deleteMany({ providerId: { $in: providerIds } }).exec(),
        this.stockModel.deleteMany({ providerId: { $in: providerIds } }).exec(),
        this.memberModel.deleteMany({ providerId: { $in: providerIds } }).exec(),
        this.providerModel.deleteMany({ _id: { $in: providerIds } }).exec(),
      ]);
    }
    if (userIds.length) {
      await Promise.all([
        this.healthProfileModel.deleteMany({ userId: { $in: userIds } }).exec(),
        this.emergencyContactModel.deleteMany({ userId: { $in: userIds } }).exec(),
        this.insuranceModel.deleteMany({ userId: { $in: userIds } }).exec(),
        this.userModel.deleteMany({ _id: { $in: userIds } }).exec(),
      ]);
    }
    return { providersRemoved: providerIds.length, usersRemoved: userIds.length };
  }

  private async ensureUser(input: {
    email: string;
    fullName: string;
    role: UserRole;
    passwordHash: string;
    consent: User['consent'];
    medicalWalletBalance?: number;
  }) {
    const existing = await this.userModel.findOne({ email: input.email }).exec();
    if (existing) return existing;
    return this.userModel.create({
      email: input.email,
      fullName: input.fullName,
      role: input.role,
      status: UserStatus.ACTIVE,
      passwordHash: input.passwordHash,
      consent: input.consent,
      country: 'IN',
      timezone: 'Asia/Kolkata',
      language: 'en',
      medicalWalletBalance: input.medicalWalletBalance ?? 0,
    });
  }

  private async ensureProvider(input: {
    name: string;
    type: ProviderCategory;
    specialty: string[];
    locations: { label: string; address: string }[];
    languages: string[];
    ownerUserId: Types.ObjectId;
    platformFeePercent: number;
    consultationFee?: number;
    departments?: string[];
    registrationNumber?: string;
  }) {
    const existing = await this.providerModel.findOne({ name: input.name }).exec();
    if (existing) return existing;
    return this.providerModel.create({
      ...input,
      status: ProviderStatus.ACTIVE,
      rating: 4.8,
      avgWaitMinutes: 15,
      verifiedAt: new Date(),
    });
  }

  private async ensureMember(
    providerId: Types.ObjectId,
    userId: Types.ObjectId,
    fullName: string,
    email: string,
    role: StaffRole,
  ) {
    const existing = await this.memberModel.findOne({ providerId, userId }).exec();
    if (existing) return existing;
    return this.memberModel.create({
      providerId,
      userId,
      fullName,
      email,
      role,
      isOwner: true,
      status: MemberStatus.ACTIVE,
    });
  }
}
