import type { Event } from '../../../../base/common/event.js';
import type { IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import type { CallDeployment, CallInvitation, MeetingAssignment, MeetingGap, MeetingInfo, MeetingMinutes, MeetingNote, MeetingReference, MeetingSegment } from '../../../../platform/call/common/callService.js';
import type { ChannelConnect, ChannelInvitation, ChannelRole } from '../../../../platform/collab/common/channelService.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export const meetingsTitle = localize2('sessions.meetings.title', 'Meetings');
export const meetingSettingsTitle = localize2('meetings.settings.title', 'Meeting settings');
export const MEETINGS_VIEW_ID = 'meetings';
export const MEETING_WORKSPACE_EDITOR_ID = 'sessions.editor.meeting';
export const MEETING_WORKSPACE_SCHEME = 'ash-meeting-workspace';
export const OPEN_MEETINGS_COMMAND = 'sessions.open.meetings';
export const SHOW_MEETING_WORKSPACE_COMMAND = 'sessions.meetings.showWorkspace';
export const START_LOCAL_MEETING_COMMAND = 'sessions.meetings.startLocal';
export const OPEN_ACTIVE_MEETING_COMMAND = 'sessions.meetings.openActive';

export function validateMeetingTitle(value: string): string | undefined {
	return !value.trim() || value.trim().length > 120
		? localize('meetings.titleValidation', 'Enter a meeting title of 1–120 characters.')
		: undefined;
}

export type LocalMeetingState = 'idle' | 'recording' | 'paused' | 'ended';

export interface LocalMeeting {
	readonly id: string;
	readonly title: string;
	readonly host: string;
	readonly createdAt: number;
	readonly startedAt: number;
	readonly endedAt: number;
	readonly state: LocalMeetingState;
	readonly openGapStartMs?: number;
	readonly segments: readonly MeetingSegment[];
	readonly gaps: readonly MeetingGap[];
	readonly minutes?: MeetingMinutes;
	readonly claims: readonly MeetingAssignment[];
	readonly notes: string;
}

export type MeetingEntry =
	| {
		readonly kind: 'local';
		readonly key: string;
		readonly id: string;
		readonly title: string;
		readonly host: string;
		readonly startedAt: number;
		readonly endedAt: number;
		readonly state: LocalMeetingState;
		readonly segmentCount: number;
		readonly hasMinutes: boolean;
		readonly actionCount: number;
		readonly searchableText: string;
	}
	| {
		readonly kind: 'channel';
		readonly key: string;
		readonly ref: MeetingReference;
		readonly channelName: string;
		readonly spaceName: string;
		readonly info: MeetingInfo;
		readonly searchableText: string;
	};

export type SelectedMeeting =
	| { readonly kind: 'local'; readonly id: string; }
	| { readonly kind: 'channel'; readonly ref: MeetingReference; readonly title: string; readonly channelName: string; }
	| { readonly kind: 'liveCall'; readonly channelId?: string; readonly channelName?: string; readonly title: string; };

export type ActiveMeetingSummary =
	| { readonly kind: 'local'; readonly id: string; readonly title: string; readonly state: 'recording' | 'paused'; readonly startedAt: number; }
	| { readonly kind: 'channel'; readonly channelId?: string; readonly channelName?: string; readonly title: string; readonly state: 'connecting' | 'connected' | 'reconnecting'; readonly muted: boolean; readonly microphoneAllowed: boolean; readonly screenSharing: boolean; readonly participants: number; };

export interface SpaceChannelSummary {
	readonly id: string;
	readonly name: string;
	readonly direct: boolean;
}

const credentialPattern = /^[0-9a-f]{64}$/i;

export function isValidCollabServerUrl(value: string): boolean {
	try {
		const url = new URL(value.trim());
		return (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
			&& !url.username
			&& !url.password
			&& !url.search
			&& !url.hash
			&& url.pathname === '/';
	} catch {
		return false;
	}
}

function normalizeServerOrigin(value: string): string | undefined {
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	const candidate = trimmed.endsWith('/') ? trimmed : trimmed + '/';
	if (!isValidCollabServerUrl(candidate)) return undefined;
	return new URL(candidate).origin;
}

/** Formats a call room invitation as a single copyable link. */
export function formatCallInvitation(invitation: CallInvitation): string {
	return `ash://call?url=${encodeURIComponent(invitation.url)}&key=${encodeURIComponent(invitation.credential)}`;
}

/**
 * Parses a pasted room invitation from any supported format:
 * - single-line link: `ash://call?url=...&key=...`
 * - JSON object: `{"url":"...","credential":"..."}` (or `serverUrl`)
 * - two-line or whitespace-separated: `<url>\n<credential>`
 */
export function parseCallInvitation(raw: string): CallInvitation | undefined {
	const trimmed = raw.trim();
	if (!trimmed) return undefined;

	if (/^ash:\/\/call\b/i.test(trimmed)) {
		try {
			const parsed = new URL(trimmed);
			const url = normalizeServerOrigin(parsed.searchParams.get('url') ?? '');
			const credential = (parsed.searchParams.get('key') ?? parsed.searchParams.get('credential') ?? '').trim();
			if (url && credentialPattern.test(credential)) {
				return { url, credential };
			}
		} catch {
			return undefined;
		}
		return undefined;
	}

	if (trimmed.startsWith('{')) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (parsed && typeof parsed === 'object') {
				const record = parsed as Record<string, unknown>;
				const rawUrl = typeof record.url === 'string' ? record.url : typeof record.serverUrl === 'string' ? record.serverUrl : '';
				const credential = typeof record.credential === 'string' ? record.credential.trim() : '';
				const url = normalizeServerOrigin(rawUrl);
				if (url && credentialPattern.test(credential)) {
					return { url, credential };
				}
			}
		} catch {
			return undefined;
		}
		return undefined;
	}

	const parts = trimmed.split(/\s+/u).filter(Boolean);
	if (parts.length === 2) {
		const url = normalizeServerOrigin(parts[0]);
		const credential = parts[1].trim();
		if (url && credentialPattern.test(credential)) {
			return { url, credential };
		}
	}
	return undefined;
}

/** Parses a pasted Team Space invitation from `ash://space?...`, JSON, or two-line format. */
export function parseSpaceInvitation(raw: string): ChannelInvitation | undefined {
	const trimmed = raw.trim();
	if (!trimmed) return undefined;

	if (/^ash:\/\/space\b/i.test(trimmed)) {
		try {
			const parsed = new URL(trimmed);
			const serverUrl = normalizeServerOrigin(parsed.searchParams.get('url') ?? parsed.searchParams.get('serverUrl') ?? '');
			const credential = (parsed.searchParams.get('key') ?? parsed.searchParams.get('credential') ?? '').trim();
			if (serverUrl && credentialPattern.test(credential)) {
				return { serverUrl, credential };
			}
		} catch {
			return undefined;
		}
		return undefined;
	}

	const parsed = parseCallInvitation(trimmed);
	return parsed ? { serverUrl: parsed.url, credential: parsed.credential } : undefined;
}

export function localMeetingReference(id: string): MeetingReference {
	return { serverUrl: 'local', spaceId: 'local', channelId: 'local', meetingId: id, memberId: 'local' };
}

export function meetingWorkspaceResource(target: SelectedMeeting): URI {
	if (target.kind === 'local') {
		return URI.from({ scheme: MEETING_WORKSPACE_SCHEME, path: '/local/' + encodeURIComponent(target.id) });
	}
	if (target.kind === 'liveCall') {
		return URI.from({ scheme: MEETING_WORKSPACE_SCHEME, path: '/call/' + encodeURIComponent(target.channelId ?? 'active') });
	}
	const { serverUrl, spaceId, memberId, channelId, meetingId } = target.ref;
	return URI.from({
		scheme: MEETING_WORKSPACE_SCHEME,
		path: '/channel/' + [serverUrl, spaceId, memberId, channelId, meetingId].map(encodeURIComponent).join('/'),
	});
}

export function formatMeetingTime(ms: number): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	if (hours > 0) {
		return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
	}
	return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatMeetingDuration(startedAt: number, endedAt: number): string {
	const totalMinutes = Math.max(1, Math.round(Math.max(0, endedAt - startedAt) / 60000));
	if (totalMinutes < 60) {
		return localize('meetings.durationMinutes', '{0}m', totalMinutes);
	}
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	return minutes > 0
		? localize('meetings.durationHoursMinutes', '{0}h {1}m', hours, minutes)
		: localize('meetings.durationHours', '{0}h', hours);
}

/** Parse one or more manually entered or pasted transcript lines into speaker/text pairs. */
export function parseTranscriptLines(raw: string, defaultSpeaker: string): { readonly speaker: string; readonly text: string; }[] {
	const lines = raw.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
	const parsed: { speaker: string; text: string; }[] = [];
	for (const line of lines) {
		// Accept "Speaker: text" or "[00:12] Speaker: text" without mistaking URLs or times for speakers.
		const cleaned = line.replace(/^\[\d{1,2}:\d{2}(?::\d{2})?\]\s*/u, '');
		const match = /^([^:/\s][^:/]{0,39}):\s+(.+)$/u.exec(cleaned);
		if (match && !/^(?:https?|mailto)$/iu.test(match[1].trim())) {
			parsed.push({ speaker: match[1].trim(), text: match[2].trim() });
		} else {
			parsed.push({ speaker: defaultSpeaker, text: cleaned });
		}
	}
	return parsed;
}

export interface ILocalMeetingsService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly onDidEndMeeting: Event<LocalMeeting>;
	readonly meetings: IObservable<readonly LocalMeeting[]>;
	readonly activeRecordingId: IObservable<string | undefined>;
	readonly liveTranscript: IObservable<string>;
	readonly recordingError: IObservable<string | undefined>;
	readonly canRecordAudio: boolean;
	readonly canSummarize: boolean;
	get(id: string): LocalMeeting | undefined;
	create(title?: string): LocalMeeting;
	rename(id: string, title: string): void;
	delete(id: string): Promise<void>;
	updateNotes(id: string, notes: string): void;
	addSegments(id: string, rawText: string, speaker?: string): readonly MeetingSegment[];
	startRecording(id: string, targetWindow: Window & typeof globalThis): Promise<void>;
	pauseRecording(id: string): Promise<void>;
	resumeRecording(id: string, targetWindow: Window & typeof globalThis): Promise<void>;
	stopRecording(id: string): Promise<void>;
	generateMinutes(id: string, fromSequence: number, throughSequence: number, signal: AbortSignal): Promise<MeetingMinutes>;
	ask(id: string, question: string, fromSequence: number, throughSequence: number, signal: AbortSignal): Promise<readonly MeetingNote[]>;
	claimAction(id: string, version: number, itemIndex: number, claimId: string): readonly MeetingAssignment[];
	releaseAction(id: string, version: number, itemIndex: number): readonly MeetingAssignment[];
	markActionStarted(id: string, version: number, itemIndex: number, claimId: string): readonly MeetingAssignment[];
}

export const ILocalMeetingsService = createServiceIdentifier<ILocalMeetingsService>('localMeetingsService');

export interface IMeetingsService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly entries: IObservable<readonly MeetingEntry[]>;
	readonly selected: IObservable<SelectedMeeting | undefined>;
	readonly activeMeeting: IObservable<ActiveMeetingSummary | undefined>;
	readonly loadingChannels: IObservable<boolean>;
	readonly channelError: IObservable<string | undefined>;
	readonly canCall: boolean;
	readonly canManageSpace: boolean;
	readonly hasSpace: boolean;
	readonly spaceName: string | undefined;
	readonly spaceRole: ChannelRole | undefined;
	readonly spaceChannels: readonly SpaceChannelSummary[];
	readonly lastCallServerUrl: string | undefined;
	refreshChannelMeetings(): Promise<void>;
	openCatalog(source?: unknown): void;
	openMeeting(target: SelectedMeeting, source?: unknown): Promise<void>;
	openLocalMeeting(id: string, source?: unknown): Promise<void>;
	openChannelMeeting(ref: MeetingReference, title: string, channelName: string, source?: unknown): Promise<void>;
	openActiveMeeting(): Promise<void>;
	startLocalMeeting(title?: string): Promise<LocalMeeting>;
	startOrJoinCall(deployment: CallDeployment, channelId?: string): Promise<void>;
	joinChannelCall(channelId: string): Promise<void>;
	createCallInvite(): Promise<CallInvitation>;
	connectSpace(params: ChannelConnect): Promise<void>;
	createSpaceChannel(name: string): Promise<string | undefined>;
	inviteSpaceMember(name: string, role: ChannelRole): Promise<ChannelInvitation | undefined>;
	getSpaceSignInKey(): Promise<ChannelInvitation | undefined>;
	disconnectSpace(): Promise<void>;
	toggleActivePauseOrMute(targetWindow: Window & typeof globalThis): Promise<void>;
	stopOrLeaveActive(): Promise<void>;
	openSpaceManagement(): Promise<void>;
	openSettings(): Promise<void>;
}

export const IMeetingsService = createServiceIdentifier<IMeetingsService>('meetingsService');
