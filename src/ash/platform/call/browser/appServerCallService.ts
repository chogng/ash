import { type RendererCapture, RendererShare, rendererSource } from './rendererShare.js';
import { ScreenChannel } from './screenChannel.js';
import { supportsDirectVideo } from './screenVideo.js';
import { canceled } from '../../../base/common/errors.js';
import { Emitter } from '../../../base/common/event.js';
import { RunOnceScheduler } from '../../../base/common/async.js';
import { decodeBase64 } from '../../../base/common/buffer.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { APP_SERVER_METHODS, type CallStatus, type CallControl } from '../../../../../.build/protocol/typescript/index.js';
import { isMeetingHost, type MeetingInfo } from '../common/callService.js';
import type { CallDeployment, CallDocument, CallInvitation, CallState, ICallService, LocalMeetingQuestion, LocalMeetingSummaryQuery, MeetingAction, MeetingAssignment, MeetingAssignmentRequest, MeetingNote, MeetingQuestion, MeetingHistoryQuery, MeetingMinutes, MeetingPage, MeetingSummaryQuery, ScreenChunk, ScreenFrame, ScreenSource, ScreenTarget } from '../common/callService.js';

const screenInterval = 1000 / 60;
const idleScreenInterval = 125;
const byteArray = Uint8Array as Uint8ArrayConstructor & { fromBase64?(encoded: string): Uint8Array<ArrayBuffer>; };

export class AppServerCallService extends Disposable implements ICallService {
	declare readonly _serviceBrand: undefined;
	private readonly meetingLifetime = new AbortController();
	private readonly meetingEnded = this._register(new Emitter<{ channelId: string; meetingId: string; }>());
	public readonly onDidEndMeeting = this.meetingEnded.event;
	private memberId = '';
	private lastMeeting: MeetingInfo | undefined;
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private readonly screensChanged = this._register(new Emitter<void>());
	public readonly onDidChangeScreens = this.screensChanged.event;
	private readonly screenPoll = this._register(new RunOnceScheduler(() => { void this.readScreens(); }, screenInterval));
	private readonly frames = new Map<string, ScreenFrame>();
	private channel: ScreenChannel | undefined;
	private publishing: RendererShare | undefined;
	private activeTracks = new Set<string>();
	private readingScreens = false;
	private nextScreenPoll = 0;
	private lastFrameAt = -Infinity;
	private mediaEpoch = 0;
	private screenGeneration = 0;
	public screenError: string | undefined;
	public get screens(): readonly ScreenFrame[] { return [...this.frames.values()]; }
	private resource: string | undefined;
	private sequence = -1;
	private revision = 0;
	private current: CallState | undefined;
	private readonly device = generateUuid();
	public get state(): CallState | undefined { return this.current; }

	constructor(private readonly client: AppServerProtocolClient, public readonly canStart = true, private readonly localBinary = false, private readonly ownSource?: RendererCapture) {
		super();
		this._register(client.onNotification(notification => {
			if (notification.method === 'call/changed') { this.accept(notification.params); }
		}));
		this._register(client.onStateChange(state => {
			if (state === 'crashed' && this.current) {
				this.current = { ...this.current, connection: 'failed', muted: true, screenSharing: false, error: 'Connection lost. Join the call again.' };
				this.resource = undefined;
				this.clearScreens();
				this.changed.fire();
			}
		}));
	}

	public async start(deployment: CallDeployment): Promise<void> {
		if (this.resource && this.current && !['ended', 'failed'].includes(this.current.connection)) { throw new Error('Leave the current call first.'); }
		this.lastMeeting = undefined;
		this.resource = generateUuid();
		this.sequence = -1;
		try {
			this.accept(await this.client.request(APP_SERVER_METHODS['call/start'], {
				resourceId: this.resource, operationId: generateUuid(), deviceId: this.device, deployment,
				screenH264: await supportsDirectVideo(),
				...(this.localBinary ? { screenBinary: true } : {}),
			}));
		} catch (error) {
			this.resource = undefined;
			throw error;
		}
	}

	public mute(muted: boolean): Promise<void> { return this.control({ type: muted ? 'mute' : 'unmute' }); }
	public deafen(deafened: boolean): Promise<void> { return this.control({ type: deafened ? 'deafen' : 'undeafen' }); }
	public selectDevice(): Promise<void> { return this.control({ type: 'selectDevice', operationId: generateUuid(), revision: this.revision }); }
	public async screenSources(): Promise<readonly ScreenSource[]> {
		const result = await this.client.request(APP_SERVER_METHODS['call/screenSources'], { resourceId: this.requireResource() });
		const sources: ScreenSource[] = result.sources.filter(source => source.target.type !== 'renderer');
		if (this.ownSource && this.channel) {
			const own = rendererSource(window.innerWidth * window.devicePixelRatio, window.innerHeight * window.devicePixelRatio);
			if (own) { sources.unshift(own); }
		}
		return sources;
	}
	public async shareScreen(target: ScreenTarget, fps?: number): Promise<void> {
		if (target.type !== 'renderer') {
			await this.control({ type: 'shareScreen', target, fps });
			this.releaseRenderer();
			return;
		}
		const channel = this.channel;
		if (!this.ownSource || !channel) { throw new Error('Local screen sharing unavailable.'); }
		await this.control({ type: 'shareScreen', target, fps: fps ?? 60 });
		if (this.isDisposed || this.channel !== channel || !this.current?.screenSharing) { return; }
		this.releaseRenderer();
		const publisher: RendererShare = new RendererShare(channel, () => {
			if (this.publishing !== publisher) { return; }
			this.releaseRenderer();
			void this.stopScreenShare().catch(() => { });
		});
		this.publishing = publisher;
		try {
			await publisher.start(this.ownSource, target.id, fps ?? 60);
		} catch (error) {
			if (this.publishing === publisher) {
				this.releaseRenderer();
				await this.stopScreenShare().catch(() => { });
			}
			throw error;
		}
	}
	private releaseRenderer(): void {
		this.publishing?.dispose();
		this.publishing = undefined;
	}
	public stopScreenShare(): Promise<void> { return this.control({ type: 'stopScreenShare' }); }
	public async meeting(action: MeetingAction): Promise<MeetingPage> {
		const resourceId = this.requireResource();
		const channelId = this.current?.channelId;
		const page = await this.client.request(APP_SERVER_METHODS['meeting/control'], { resourceId, action });
		const info = page.meetings[0];
		const previous = this.lastMeeting;
		if (channelId && resourceId === this.resource && info && this.current?.connection === 'connected') {
			// A poll can finish after a handoff or a stop from another control surface.
			if (previous && (info.ordinal < previous.ordinal || (info.id === previous.id &&
				(previous.state === 'ended' || (info.hostRevision ?? 0) < (previous.hostRevision ?? 0))))) return page;
			if (info.state === 'ended') {
				if (action.type === 'stop' && action.meetingId === info.id && previous?.id === info.id && isMeetingHost(info, this.memberId) && info.canRead) {
					this.finishHostedMeeting(channelId);
				}
			} else if (info.hostId !== undefined || action.type === 'start' || action.type === 'resume') {
				this.lastMeeting = info;
			}
		}
		return page;
	}

	public meetingHistory(query: MeetingHistoryQuery): Promise<MeetingPage> {
		return this.client.request(APP_SERVER_METHODS['meeting/history'], query);
	}

	public async assignMeeting(query: MeetingAssignmentRequest): Promise<readonly MeetingAssignment[]> {
		const result = await this.client.request(APP_SERVER_METHODS['meeting/assign'], query);
		return result.assignments;
	}

	public async askMeeting(query: MeetingQuestion, caller: AbortSignal): Promise<readonly MeetingNote[]> {
		const result = await this.generateMeeting(caller, 'meeting/ask/cancel', (operationId, signal) =>
			this.client.request(APP_SERVER_METHODS['meeting/ask'], { ...query, operationId },
				{ signal, timeoutMs: 600000, timeoutBehavior: 'rejectRequest' }));
		return result.items;
	}

	public summarizeMeeting(query: MeetingSummaryQuery, caller: AbortSignal): Promise<MeetingMinutes> {
		return this.generateMeeting(caller, 'meeting/summarize/cancel', (operationId, signal) =>
			this.client.request(APP_SERVER_METHODS['meeting/summarize'], { ...query, operationId },
				{ signal, timeoutMs: 600000, timeoutBehavior: 'rejectRequest' }));
	}

	public summarizeLocalMeeting(query: LocalMeetingSummaryQuery, caller: AbortSignal): Promise<MeetingMinutes> {
		return this.generateMeeting(caller, 'meeting/local/summarize/cancel', (operationId, signal) =>
			this.client.request(APP_SERVER_METHODS['meeting/local/summarize'], {
				expectedVersion: query.expectedVersion,
				options: query.options,
				segments: [...query.segments],
				operationId,
			}, { signal, timeoutMs: 600000, timeoutBehavior: 'rejectRequest' }));
	}

	public async askLocalMeeting(query: LocalMeetingQuestion, caller: AbortSignal): Promise<readonly MeetingNote[]> {
		const result = await this.generateMeeting(caller, 'meeting/local/ask/cancel', (operationId, signal) =>
			this.client.request(APP_SERVER_METHODS['meeting/local/ask'], {
				question: query.question,
				segments: [...query.segments],
				operationId,
			}, { signal, timeoutMs: 600000, timeoutBehavior: 'rejectRequest' }));
		return result.items;
	}

	private async generateMeeting<T>(caller: AbortSignal, cancelMethod: 'meeting/ask/cancel' | 'meeting/summarize/cancel' | 'meeting/local/ask/cancel' | 'meeting/local/summarize/cancel', request: (id: string, signal: AbortSignal) => Promise<T>): Promise<T> {
		const signal = AbortSignal.any([caller, this.meetingLifetime.signal]);
		signal.throwIfAborted();
		const operationId = generateUuid();
		const generation = this.client.generation;
		const cancel = () => {
			if (generation === this.client.generation && this.client.state === 'ready') {
				void this.client.request(APP_SERVER_METHODS[cancelMethod], { operationId }, { timeoutBehavior: 'rejectRequest' }).catch(() => undefined);
			}
		};
		signal.addEventListener('abort', cancel, { once: true });
		try {
			const result = await request(operationId, signal);
			if (signal.aborted || generation !== this.client.generation || this.client.state !== 'ready') throw canceled();
			return result;
		} catch (error) {
			if (!signal.aborted) cancel();
			throw error;
		} finally {
			signal.removeEventListener('abort', cancel);
		}
	}

	public async invite(): Promise<CallInvitation> {
		return this.client.request(APP_SERVER_METHODS['call/invite'], { resourceId: this.requireResource(), operationId: generateUuid(), revision: this.revision, role: 'speaker' });
	}
	public async shareDocument(document: CallDocument): Promise<void> {
		this.accept(await this.client.request(APP_SERVER_METHODS['call/document'], {
			resourceId: this.requireResource(), operationId: generateUuid(), revision: this.revision,
			change: { type: 'share', document: { ...document } },
		}));
	}
	public async unshareDocument(document: CallDocument): Promise<void> {
		this.accept(await this.client.request(APP_SERVER_METHODS['call/document'], {
			resourceId: this.requireResource(), operationId: generateUuid(), revision: this.revision,
			change: { type: 'unshare', serverUrl: document.serverUrl, roomId: document.roomId },
		}));
	}
	public async leave(): Promise<void> {
		this.accept(await this.client.request(APP_SERVER_METHODS['call/leave'], { resourceId: this.requireResource() }));
	}
	public async end(): Promise<void> {
		const channelId = this.current?.channelId;
		const status = await this.client.request(APP_SERVER_METHODS['call/end'], { resourceId: this.requireResource(), operationId: generateUuid(), revision: this.revision });
		this.accept(status);
		if (status.resourceId === this.resource && status.connection === 'ended' && channelId) this.finishHostedMeeting(channelId);
	}
	private finishHostedMeeting(channelId: string): void {
		const info = this.lastMeeting;
		if (!info || info.state === 'ended' || !info.canRead || !isMeetingHost(info, this.memberId)) return;
		this.lastMeeting = { ...info, state: 'ended' };
		this.meetingEnded.fire({ channelId, meetingId: info.id });
	}
	private async control(control: CallControl): Promise<void> {
		this.accept(await this.client.request(APP_SERVER_METHODS['call/control'], { resourceId: this.requireResource(), control }));
	}
	private requireResource(): string {
		if (!this.resource) { throw new Error('Join a call first.'); }
		return this.resource;
	}
	private accept(status: CallStatus): void {
		if (status.resourceId !== this.resource || status.sequence < this.sequence) { return; }
		this.sequence = status.sequence;
		this.revision = status.call.revision;
		if (this.mediaEpoch !== status.call.mediaEpoch || status.connection !== 'connected') { this.clearScreens(); }
		this.mediaEpoch = status.call.mediaEpoch;
		if (!status.screenSharing) { this.releaseRenderer(); }
		this.memberId = status.memberId;
		const role = status.call.members.find(member => member.id === status.memberId)?.role;
		this.current = {
			channelId: status.call.channelId ?? undefined,
			connection: status.connection, muted: status.muted, deafened: status.deafened,
			microphoneAllowed: status.microphoneAllowed, canManage: role === 'owner',
			screenSharing: status.screenSharing, screenAllowed: role === 'owner' || role === 'speaker',
			participants: status.participants.map(({ id, name, muted }) => ({ id, name, muted })), error: status.error,
			documents: status.call.documents.map(document => ({
				serverUrl: document.serverUrl, roomId: document.roomId, schemaId: document.schemaId,
				contentType: document.contentType, title: document.title,
			})),
		};
		if (status.connection === 'ended' && status.call.channelId && (status.call.mediaState.state === 'closed' || status.call.mediaState.state === 'closing')) {
			this.finishHostedMeeting(status.call.channelId);
		}
		this.changed.fire();
		if (status.connection === 'connected' && !this.readingScreens && !this.screenPoll.isScheduled()) { this.screenPoll.schedule(); }
	}

	public override dispose(): void {
		this.meetingLifetime.abort();
		this.clearScreens();
		super.dispose();
	}

	private clearScreens(): void {
		this.screenGeneration++;
		this.closeChannel();
		this.screenPoll.cancel();
		this.nextScreenPoll = 0;
		this.lastFrameAt = -Infinity;
		this.frames.clear();
		this.screenError = undefined;
		this.screensChanged.fire();
	}

	private closeChannel(): void {
		this.releaseRenderer();
		this.channel?.dispose();
		this.channel = undefined;
		this.activeTracks.clear();
	}

	private async readScreens(): Promise<void> {
		if (this.isDisposed || this.readingScreens || !this.resource || this.current?.connection !== 'connected') { return; }
		const resource = this.resource;
		const epoch = this.mediaEpoch;
		const generation = this.screenGeneration;
		// Maintain the presentation cadence across timer jitter and IPC work.
		const now = performance.now();
		if (!this.nextScreenPoll || this.nextScreenPoll < now - screenInterval) { this.nextScreenPoll = now; }
		this.nextScreenPoll += screenInterval;
		this.readingScreens = true;
		try {
			const result = await this.client.request(APP_SERVER_METHODS['call/screenFrames'], { resourceId: resource });
			if (this.isDisposed || resource !== this.resource || epoch !== this.mediaEpoch || generation !== this.screenGeneration || result.mediaEpoch !== epoch || this.current?.connection !== 'connected') { return; }
			if (result.tracks.length > 8 || result.frames.length > 8 * 12) { throw new Error('Too many shared screens.'); }
			let changed = !!this.screenError || result.frames.length > 0;
			const endpoint = this.localBinary ? result.channel : undefined;
			if (this.channel && (!endpoint || !this.channel.matches(endpoint))) {
				this.closeChannel();
				this.frames.clear();
				changed = true;
			}
			if (endpoint) {
				this.activeTracks = new Set(result.tracks);
				if (!this.channel) {
					const channel: ScreenChannel = new ScreenChannel(endpoint, frame => {
						if (this.channel !== channel || !this.activeTracks.has(frame.trackId)) { return; }
						this.frames.set(frame.trackId, frame);
						this.screensChanged.fire();
					}, () => {
						if (this.channel !== channel) { return; }
						this.closeChannel();
						this.frames.clear();
						this.screenError = 'Shared screen disconnected. Reconnecting…';
						this.screensChanged.fire();
					});
					this.channel = channel;
				}
			}
			for (const id of this.frames.keys()) {
				if (!result.tracks.includes(id)) { this.frames.delete(id); changed = true; }
			}
			// Interdependent chunks from one poll must reach the decoder together, in order.
			const batches = new Map<string, ScreenChunk[]>();
			for (const frame of result.frames) {
				const { trackId, participantId } = frame;
				const encoded = 'h264' in frame ? frame.h264 : frame.jpeg;
				if (!result.tracks.includes(trackId) || !encoded || encoded.length > 2_796_204) { throw new Error('Invalid shared screen frame.'); }
				const data = byteArray.fromBase64?.(encoded) ?? decodeBase64(encoded).buffer;
				if ('h264' in frame) {
					const chunks = batches.get(trackId) ?? [];
					if (chunks.length >= 12 || ![0, 90, 180, 270].includes(frame.rotation) || frame.sequence !== (frame.sequence >>> 0)) { throw new Error('Invalid shared screen chunk.'); }
					chunks.push({ data, sequence: frame.sequence, key: frame.key, rotation: frame.rotation });
					batches.set(trackId, chunks);
					this.frames.set(trackId, { trackId, participantId, chunks });
				} else {
					this.frames.set(trackId, { trackId, participantId, data });
				}
			}
			if (result.frames.length) { this.lastFrameAt = performance.now(); }
			this.screenError = undefined;
			if (changed) { this.screensChanged.fire(); }
		} catch (error) {
			if (!this.isDisposed && resource === this.resource && epoch === this.mediaEpoch && generation === this.screenGeneration && this.current?.connection === 'connected') {
				this.closeChannel();
				this.frames.clear();
				this.screenError = error instanceof Error ? error.message : 'Could not receive shared screens.';
				this.screensChanged.fire();
			}
		} finally {
			this.readingScreens = false;
			if (!this.isDisposed && this.current?.connection === 'connected') {
				// Back off for static shares as well as rooms with no shared screens.
				const finished = performance.now();
				const active = !this.channel && this.frames.size && finished - this.lastFrameAt < idleScreenInterval;
				const delay = active ? Math.max(0, this.nextScreenPoll - finished) : idleScreenInterval;
				this.screenPoll.schedule(this.screenError ? 1000 : delay);
			}
		}
	}
}
