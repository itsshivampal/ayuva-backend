import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AuditAction } from '../../audit-log/schemas/audit-log.schema';
import {
  Appointment,
  AppointmentDocument,
} from '../../core/appointments/schemas/appointment.schema';
import { User, UserDocument } from '../../core/users/schemas/user.schema';
import { AppNotificationsService } from '../../notifications/app-notifications.service';
import { UserPushService } from '../../notifications/user-push.service';
import {
  AdmissionDocument,
  PartnerAdmission,
} from '../hospital/schemas/admission.schema';
import { ErVisit, ErVisitDocument } from '../hospital/schemas/er-visit.schema';
import { PartnerPatientsService } from '../clinical/partner-patients.service';
import {
  PartnerPatientIntake,
  PartnerPatientIntakeDocument,
} from '../clinical/schemas/patient-intake.schema';
import type { PartnerActor } from '../rbac/partner-perm.guard';
import { StartTeleconsultDto } from './dto/teleconsult.dto';
import {
  Teleconsult,
  TeleconsultDocument,
  TeleconsultStatus,
} from './schemas/teleconsult.schema';

/** How long the join links work. */
const ROOM_TTL_MS = 2 * 60 * 60_000;
/** A prescription signed this long after a video consultation counts as written on it. */
export const TELECONSULT_RX_WINDOW_MS = 12 * 60 * 60_000;

export type TeleconsultRole = 'doctor' | 'patient' | 'family';

export interface JoinClaims {
  callId: string;
  role: TeleconsultRole;
  name: string;
}

/** STUN for every call; a TURN relay when configured (needed behind strict mobile networks). */
export function iceServers(): {
  urls: string | string[];
  username?: string;
  credential?: string;
}[] {
  const list: {
    urls: string | string[];
    username?: string;
    credential?: string;
  }[] = [
    {
      urls: (
        process.env.TELECONSULT_STUN_URLS || 'stun:stun.l.google.com:19302'
      )
        .split(',')
        .map((u) => u.trim())
        .filter(Boolean),
    },
  ];
  const turn = process.env.TELECONSULT_TURN_URLS?.split(',')
    .map((u) => u.trim())
    .filter(Boolean);
  if (turn?.length)
    list.push({
      urls: turn,
      username: process.env.TELECONSULT_TURN_USERNAME ?? '',
      credential: process.env.TELECONSULT_TURN_CREDENTIAL ?? '',
    });
  return list;
}

/**
 * Video consultations, browser first (the patient joins from a link on their
 * phone; inside the app later). A two-person WebRTC room per consultation;
 * this service opens and ends rooms and signs the join links. Nothing is
 * recorded. Booking stays "Confirmed (Pay later / pilot)" until a payment
 * gateway exists.
 */
@Injectable()
export class PartnerTeleconsultService {
  private readonly endListeners = new Set<(callId: string) => void>();

  constructor(
    @InjectModel(Teleconsult.name)
    private readonly callModel: Model<TeleconsultDocument>,
    @InjectModel(Appointment.name)
    private readonly appointmentModel: Model<AppointmentDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(PartnerPatientIntake.name)
    private readonly intakeModel: Model<PartnerPatientIntakeDocument>,
    @InjectModel(PartnerAdmission.name)
    private readonly admissionModel: Model<AdmissionDocument>,
    @InjectModel(ErVisit.name)
    private readonly erModel: Model<ErVisitDocument>,
    private readonly notifications: AppNotificationsService,
    private readonly push: UserPushService,
    private readonly patients: PartnerPatientsService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly audit: AuditLogService,
  ) {}

  /** The socket gateway listens so "end" reaches both browsers. */
  onEnd(fn: (callId: string) => void): () => void {
    this.endListeners.add(fn);
    return () => this.endListeners.delete(fn);
  }

  async start(actor: PartnerActor, dto: StartTeleconsultDto) {
    if (dto.consent !== true)
      throw new BadRequestException(
        "Record the patient's consent to a video consultation first",
      );
    const patient = await this.patients.assertLinked(actor, dto.patientId);
    if (dto.appointmentId) {
      const ok = await this.appointmentModel.exists({
        _id: dto.appointmentId,
        providerId: actor.provider._id,
        patientId: patient._id,
      });
      if (!ok)
        throw new NotFoundException('Appointment not found for this patient');
    }
    const now = new Date();
    // Re-opening the same consultation keeps the room (and the link already sent).
    let call = await this.callModel
      .findOne({
        providerId: actor.provider._id,
        patientId: patient._id,
        doctorMemberId: actor.member._id,
        status: { $ne: TeleconsultStatus.ENDED },
        expiresAt: { $gt: now },
      })
      .sort({ createdAt: -1 })
      .exec();
    if (!call) {
      call = await this.callModel.create({
        providerId: actor.provider._id,
        patientId: patient._id,
        patientName: patient.fullName,
        ...(dto.appointmentId && {
          appointmentId: new Types.ObjectId(dto.appointmentId),
        }),
        doctorMemberId: actor.member._id,
        doctorName: actor.member.fullName,
        consentAt: now,
        consentByName: actor.member.fullName,
        expiresAt: new Date(now.getTime() + ROOM_TTL_MS),
      });
      await this.record(
        actor,
        call,
        'Video consultation opened (patient consent recorded)',
      );
    }
    const [user, intake, admission, erVisit] = await Promise.all([
      this.userModel
        .findById(patient._id)
        .select('phone managedByProviderId')
        .lean()
        .exec(),
      this.intakeModel
        .findOne({ providerId: actor.provider._id, patientId: patient._id })
        .select('phone')
        .lean()
        .exec(),
      this.admissionModel
        .findOne({ providerId: actor.provider._id, patientId: patient._id })
        .sort({ admittedAt: -1 })
        .select('patientPhone')
        .lean()
        .exec(),
      this.erModel
        .findOne({ providerId: actor.provider._id, patientId: patient._id })
        .sort({ arrivedAt: -1 })
        .select('phone')
        .lean()
        .exec(),
    ]);
    const patientToken = this.sign(call, 'patient', patient.fullName);
    const first = patient.fullName.split(/\s+/)[0] ?? patient.fullName;
    const familyToken = this.sign(call, 'family', `${first}'s Family`);
    const baseUrl = this.config.get<string>('frontend.url') ?? '';
    const patientLink = `${baseUrl}/call/${patientToken}`;
    const familyLink = `${baseUrl}/call/${familyToken}`;
    const ringSent = await this.sendAppRing(
      actor,
      call,
      patient._id.toString(),
      patientToken,
      patientLink,
      !user?.managedByProviderId,
    );
    return {
      ...this.view(call),
      doctorToken: this.sign(call, 'doctor', actor.member.fullName),
      patientLink,
      familyLink,
      ringSent,
      // For "Send on WhatsApp": pulled automatically from User, Intake, Admission, or ER.
      patientPhone:
        user?.phone ??
        intake?.phone ??
        admission?.patientPhone ??
        erVisit?.phone ??
        null,
      iceServers: iceServers(),
    };
  }

  async ring(actor: PartnerActor, id: string) {
    const call = await this.own(actor, id);
    if (call.status === TeleconsultStatus.ENDED || call.expiresAt < new Date())
      throw new BadRequestException('This consultation has ended');
    const patientToken = this.sign(call, 'patient', call.patientName);
    const baseUrl = this.config.get<string>('frontend.url') ?? '';
    const patientLink = `${baseUrl}/call/${patientToken}`;
    const user = await this.userModel
      .findById(call.patientId)
      .select('managedByProviderId')
      .lean()
      .exec();
    const ringSent = await this.sendAppRing(
      actor,
      call,
      call.patientId.toString(),
      patientToken,
      patientLink,
      !user?.managedByProviderId,
    );
    return { ringSent };
  }

  private async sendAppRing(
    actor: PartnerActor,
    call: TeleconsultDocument,
    patientUserId: string,
    patientToken: string,
    patientLink: string,
    hasAppAccount: boolean,
  ): Promise<boolean> {
    if (!hasAppAccount) return false;
    try {
      await this.notifications.create(patientUserId, {
        trigger: 'teleconsult_ring',
        category: 'appointments',
        title: 'Incoming Video Consultation',
        message: `${actor.member.fullName} at ${actor.provider.name} is calling you in the video room.`,
        lockScreenText: 'Incoming video consultation — tap to join',
        actionLabel: 'Join Call',
        actionRoute: `/call/${patientToken}`,
        actionParams: { callId: call.id, token: patientToken, url: patientLink },
      });
      await this.push
        .send(
          patientUserId,
          {
            title: 'Incoming Video Consultation',
            body: `${actor.member.fullName} (${actor.provider.name}) is calling you`,
            data: {
              type: 'teleconsult_ring',
              callId: call.id,
              route: `/call/${patientToken}`,
              url: patientLink,
            },
          },
          { wake: true },
        )
        .catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  }

  async end(actor: PartnerActor, id: string) {
    const call = await this.own(actor, id);
    if (call.status !== TeleconsultStatus.ENDED) {
      await this.markEnded(call.id);
      await this.record(actor, call, 'Video consultation ended');
    }
    return this.view((await this.callModel.findById(call._id).exec())!);
  }

  async get(actor: PartnerActor, id: string) {
    return this.view(await this.own(actor, id));
  }

  /** What the patient's or family member's join page shows; the link itself is the credential. */
  async publicInfo(token: string) {
    const claims = this.verify(token);
    if (!claims || (claims.role !== 'patient' && claims.role !== 'family'))
      throw new NotFoundException('This link is not valid');
    const call = await this.callModel
      .findById(claims.callId)
      .populate<{ providerId: { name: string } }>('providerId', 'name')
      .exec();
    if (!call) throw new NotFoundException('This link is not valid');
    const ended =
      call.status === TeleconsultStatus.ENDED || call.expiresAt < new Date();
    return {
      status: ended ? TeleconsultStatus.ENDED : call.status,
      role: claims.role,
      doctorName: call.doctorName,
      organisation:
        (call.providerId as unknown as { name?: string })?.name ?? '',
      // First name only on a page reached by a link.
      patientFirstName: call.patientName.split(/\s+/)[0] ?? '',
      expiresAt: call.expiresAt.toISOString(),
      iceServers: iceServers(),
    };
  }

  /** Checks a join token for the socket: a live room and the role it was issued for. */
  async admit(token: string): Promise<JoinClaims | null> {
    const claims = this.verify(token);
    if (!claims) return null;
    const call = await this.callModel
      .findById(claims.callId)
      .select('status expiresAt')
      .lean()
      .exec();
    if (
      !call ||
      call.status === TeleconsultStatus.ENDED ||
      call.expiresAt < new Date()
    )
      return null;
    return claims;
  }

  async patientJoined(callId: string) {
    await this.callModel
      .updateOne(
        { _id: callId, status: { $ne: TeleconsultStatus.ENDED } },
        {
          $set: { status: TeleconsultStatus.LIVE },
          $min: { patientJoinedAt: new Date() },
        },
      )
      .exec();
  }

  async markEnded(callId: string) {
    await this.callModel
      .updateOne(
        { _id: callId },
        { $set: { status: TeleconsultStatus.ENDED, endedAt: new Date() } },
      )
      .exec();
    for (const fn of this.endListeners) fn(callId);
  }

  /** Did this doctor see this patient on video recently? (Prescription rules apply.) */
  async recentFor(
    providerId: Types.ObjectId,
    patientId: Types.ObjectId,
    memberId: Types.ObjectId,
  ) {
    return this.callModel.exists({
      providerId,
      patientId,
      doctorMemberId: memberId,
      createdAt: { $gt: new Date(Date.now() - TELECONSULT_RX_WINDOW_MS) },
    });
  }

  private sign(
    call: TeleconsultDocument,
    role: TeleconsultRole,
    name: string,
  ) {
    return this.jwt.sign(
      { callId: call.id, role, name, purpose: 'teleconsult' },
      {
        secret: this.secret(),
        expiresIn: Math.max(
          60,
          Math.floor((call.expiresAt.getTime() - Date.now()) / 1000),
        ),
      },
    );
  }

  private verify(token: string): JoinClaims | null {
    try {
      const p = this.jwt.verify<JoinClaims & { purpose?: string }>(token, {
        secret: this.secret(),
      });
      if (p.purpose !== 'teleconsult' || !Types.ObjectId.isValid(p.callId))
        return null;
      return { callId: p.callId, role: p.role, name: p.name };
    } catch {
      return null;
    }
  }

  /** A key of its own, so a join link can't pass as a sign-in token or vice versa. */
  private secret() {
    return `${this.config.get<string>('jwt.accessSecret')}::teleconsult`;
  }

  private async own(actor: PartnerActor, id: string) {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Consultation not found');
    const call = await this.callModel
      .findOne({
        _id: id,
        providerId: actor.provider._id,
        doctorMemberId: actor.member._id,
      })
      .exec();
    if (!call) throw new NotFoundException('Consultation not found');
    return call;
  }

  private view(c: TeleconsultDocument) {
    const ended =
      c.status === TeleconsultStatus.ENDED || c.expiresAt < new Date();
    return {
      id: c.id,
      status: ended ? TeleconsultStatus.ENDED : c.status,
      patientId: c.patientId.toString(),
      patientName: c.patientName,
      appointmentId: c.appointmentId?.toString() ?? null,
      doctorName: c.doctorName,
      consentAt: c.consentAt.toISOString(),
      patientJoinedAt: c.patientJoinedAt?.toISOString() ?? null,
      endedAt: c.endedAt?.toISOString() ?? null,
      expiresAt: c.expiresAt.toISOString(),
    };
  }

  private record(
    actor: PartnerActor,
    call: TeleconsultDocument,
    label: string,
  ) {
    return this.audit.record({
      actorId: actor.userId,
      action: AuditAction.PARTNER_TELECONSULT,
      targetType: 'Teleconsult',
      targetId: call.id,
      metadata: {
        providerId: actor.provider.id,
        patientId: call.patientId.toString(),
        label,
      },
    });
  }
}
