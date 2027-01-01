import type { Event } from '../../../base/common/event.js';
import type { ChannelMember } from '../../collab/common/channelService.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export type CallDeployment = { readonly type: 'local'; } | { readonly type: 'server'; readonly url: string; readonly administrator: string; } | { readonly type: 'invitation'; readonly url: string; readonly credential: string; };
/** A reference to an independently authorized document, without contents or credentials. */
export interface CallDocument {
	readonly serverUrl: string;
	readonly roomId: string;
	readonly schemaId: string;
	readonly contentType: string;
	readonly title: string;
}
export interface CallState {
	readonly channelId?: string;
	readonly connection: 'connecting' | 'connected' | 'reconnecting' | 'ended' | 'failed';
	readonly muted: boolean;
	readonly deafened: boolean;
	readonly microphoneAllowed: boolean;
	/** Room management, including starting meetings and reclaiming hosting. */
	readonly canManage: boolean;
	readonly screenSharing: boolean;
	readonly screenAllowed: boolean;
	readonly participants: readonly { readonly id: string; readonly name?: string; readonly muted: boolean; }[];
	readonly documents: readonly CallDocument[];
	readonly error: string | null;
}
export interface CallInvitation { readonly url: string; readonly credential: string; }
export type ScreenTarget = { readonly type: 'display' | 'window'; readonly id: string; }
	| { readonly type: 'renderer'; readonly id: { readonly session: string; readonly width: number; readonly height: number; }; };
export interface ScreenSource { readonly target: ScreenTarget; readonly title: string; readonly width: number; readonly height: number; }
export interface ScreenChunk {
	readonly data: Uint8Array<ArrayBuffer>;
	readonly sequence: number;
	readonly key: boolean;
	readonly rotation: number;
}
export type ScreenFrame = { readonly trackId: string; readonly participantId: string; } & (
	| { readonly data: Uint8Array<ArrayBuffer>; readonly chunks?: undefined; }
	| { readonly chunks: readonly ScreenChunk[]; readonly data?: undefined; }
);
export interface MeetingPermissions {
	readonly revision: number;
	readonly transcription: boolean;
	readonly minutes: boolean;
	readonly questions: boolean;
	readonly sharing: boolean;
}
export type MeetingPermission = Exclude<keyof MeetingPermissions, 'revision'>;
export type MeetingAction =
	| { type: 'setPermission'; permission: MeetingPermission; enabled: boolean; expectedRevision: number; }
	| { type: 'read'; meetingId: string | null; after: number; }
	| { type: 'start'; operationId: string; title: string; }
	| { type: 'consent'; meetingId: string; accept: boolean; }
	| { type: 'hostCandidates'; meetingId: string; }
	| { type: 'transferHost'; meetingId: string; memberId: string; hostRevision: number; }
	| { type: 'takeOver'; meetingId: string; hostRevision: number; }
	| { type: 'pause' | 'resume' | 'stop'; meetingId: string; };
export interface MeetingInfo {
	readonly id: string;
	readonly ordinal: number;
	readonly title: string;
	readonly host: string;
	readonly hostId?: string;
	readonly hostRevision?: number;
	readonly startedAt: number;
	readonly endedAt: number;
	readonly state: 'waiting' | 'starting' | 'recording' | 'paused' | 'ended';
	readonly confirmed: boolean;
	/** Current host during transcription and final host for shared minutes. */
	readonly canManage: boolean;
	readonly pending: number;
	readonly canRead: boolean;
	readonly failure: boolean;
}
export function isMeetingHost(info: MeetingInfo, memberId: string): boolean {
	return info.canManage && (info.hostId === undefined || info.hostId === memberId);
}
export interface MeetingSegment {
	readonly sequence: number;
	readonly memberId: string;
	readonly speaker: string;
	readonly startMs: number;
	readonly endMs: number;
	readonly text: string;
}
export interface MeetingNote {
	readonly kind: 'summary' | 'decision' | 'action';
	readonly text: string;
	readonly sources: readonly number[];
}
export interface MeetingMinutes {
	readonly version: number;
	readonly createdAt: number;
	readonly fromSequence: number;
	readonly throughSequence: number;
	readonly items: readonly MeetingNote[];
}
export interface MeetingGap {
	readonly startMs: number;
	readonly endMs: number;
}
export interface MeetingMinutesOptions {
	readonly language: 'auto' | 'zh-CN' | 'en';
	readonly template: 'standard' | 'summary' | 'actions';
}
export interface MeetingSummaryQuery {
	readonly options: MeetingMinutesOptions;
	readonly serverUrl: string;
	readonly spaceId: string;
	readonly channelId: string;
	readonly meetingId: string;
	readonly expectedVersion: number;
	readonly fromSequence: number;
	readonly throughSequence: number;
}
export interface MeetingReference {
	readonly serverUrl: string;
	readonly spaceId: string;
	readonly channelId: string;
	readonly meetingId: string;
	readonly memberId: string;
}
export interface MeetingQuestion extends MeetingReference {
	readonly question: string;
	readonly fromSequence: number;
	readonly throughSequence: number;
}
export interface LocalMeetingSummaryQuery {
	readonly options: MeetingMinutesOptions;
	readonly expectedVersion: number;
	readonly segments: readonly MeetingSegment[];
}
export interface LocalMeetingQuestion {
	readonly question: string;
	readonly segments: readonly MeetingSegment[];
}
export interface MeetingAssignment {
	readonly version: number;
	readonly itemIndex: number;
	readonly claimId: string;
	readonly memberId: string;
	readonly started: boolean;
}
export interface MeetingAssignmentRequest extends MeetingReference {
	readonly version: number;
	readonly itemIndex: number;
	readonly claimId: string;
	readonly change: 'claim' | 'release' | 'start';
	readonly operationId: string;
}
export interface MeetingPage {
	readonly permissions?: MeetingPermissions;
	readonly hostCandidates?: readonly ChannelMember[];
	readonly readerId?: string;
	readonly assignments?: readonly MeetingAssignment[];
	readonly minutes?: MeetingMinutes;
	readonly gaps?: readonly MeetingGap[];
	readonly meetings: readonly MeetingInfo[];
	readonly segments: readonly MeetingSegment[];
	readonly hasMore: boolean;
}
export interface MeetingHistoryQuery {
	readonly purpose?: 'shareMinutes' | 'shareAnswer';
	readonly serverUrl: string;
	readonly spaceId: string;
	readonly channelId: string;
	readonly meetingId: string | null;
	readonly before: number;
	readonly after: number;
}
export interface ICallService {
	readonly _serviceBrand: undefined;
	readonly canStart?: boolean;
	readonly onDidChange: Event<void>;
	readonly onDidChangeScreens: Event<void>;
	/** Fired for the current host when transcription stops or the room closes. */
	readonly onDidEndMeeting?: Event<{ readonly channelId: string; readonly meetingId: string; }>;
	readonly screens: readonly ScreenFrame[];
	readonly screenError: string | undefined;
	readonly state: CallState | undefined;
	meeting?(action: MeetingAction): Promise<MeetingPage>;
	askMeeting?(query: MeetingQuestion, signal: AbortSignal): Promise<readonly MeetingNote[]>;
	assignMeeting?(query: MeetingAssignmentRequest): Promise<readonly MeetingAssignment[]>;
	summarizeMeeting?(query: MeetingSummaryQuery, signal: AbortSignal): Promise<MeetingMinutes>;
	summarizeLocalMeeting?(query: LocalMeetingSummaryQuery, signal: AbortSignal): Promise<MeetingMinutes>;
	askLocalMeeting?(query: LocalMeetingQuestion, signal: AbortSignal): Promise<readonly MeetingNote[]>;
	meetingHistory?(query: MeetingHistoryQuery): Promise<MeetingPage>;
	start(deployment: CallDeployment): Promise<void>;
	mute(muted: boolean): Promise<void>;
	deafen(deafened: boolean): Promise<void>;
	selectDevice(): Promise<void>;
	screenSources(): Promise<readonly ScreenSource[]>;
	shareScreen(target: ScreenTarget, fps?: number): Promise<void>;
	stopScreenShare(): Promise<void>;
	invite(): Promise<CallInvitation>;
	shareDocument(document: CallDocument): Promise<void>;
	unshareDocument(document: CallDocument): Promise<void>;
	leave(): Promise<void>;
	end(): Promise<void>;
}
export const ICallService = createServiceIdentifier<ICallService>('callService');
