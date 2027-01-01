import { Emitter } from '../../../../base/common/event.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { derived, observableFromEvent, observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { ICallService, type CallDeployment, type CallInvitation, type MeetingInfo, type MeetingReference } from '../../../../platform/call/common/callService.js';
import { IChannelService, isArchivedDirect, type ChannelConnect, type ChannelInvitation, type ChannelRole } from '../../../../platform/collab/common/channelService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ActiveMeetingContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { entryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import {
	ILocalMeetingsService,
	MEETINGS_VIEW_ID,
	SHOW_MEETING_WORKSPACE_COMMAND,
	type ActiveMeetingSummary,
	type IMeetingsService,
	type LocalMeeting,
	type MeetingEntry,
	type SelectedMeeting,
	type SpaceChannelSummary,
} from './meetings.js';

const lastCallServerKey = 'sessions.meetings.lastCallServerUrl';

interface CachedChannelMeeting {
	readonly ref: MeetingReference;
	readonly channelName: string;
	readonly spaceName: string;
	readonly info: MeetingInfo;
}

export class MeetingsService extends Disposable implements IMeetingsService {
	declare readonly _serviceBrand: undefined;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;

	private readonly channels: IChannelService | undefined;
	private readonly calls: ICallService | undefined;
	private readonly spaceWatch = this._register(new MutableDisposable());
	private readonly channelMeetings = observableValue<readonly CachedChannelMeeting[]>(this, []);
	readonly selected = observableValue<SelectedMeeting | undefined>(this, undefined);
	readonly loadingChannels = observableValue<boolean>(this, false);
	readonly channelError = observableValue<string | undefined>(this, undefined);

	private refreshEpoch = 0;

	readonly entries;
	readonly activeMeeting;

	constructor(
		@ILocalMeetingsService private readonly localMeetings: ILocalMeetingsService,
		@ICustomViewService private readonly customViews: ICustomViewService,
		@ICommandService private readonly commands: ICommandService,
		@IContextKeyService contexts: IContextKeyService,
		@IStorageService private readonly storage: IStorageService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.channels = instantiation.invokeFunction(accessor => accessor.getOptional(IChannelService));
		this.calls = instantiation.invokeFunction(accessor => accessor.getOptional(ICallService));

		const callState = this.calls
			? observableFromEvent(this, this.calls.onDidChange, () => this.calls!.state)
			: observableValue(this, undefined);
		const channelSpace = this.channels
			? observableFromEvent(this, this.channels.onDidChange, () => this.channels!.space)
			: observableValue(this, undefined);

		this.entries = derived<readonly MeetingEntry[]>(reader => {
			const locals: MeetingEntry[] = this.localMeetings.meetings.read(reader).map(meeting => ({
				kind: 'local',
				key: 'local:' + meeting.id,
				id: meeting.id,
				title: meeting.title,
				host: meeting.host,
				startedAt: meeting.startedAt,
				endedAt: meeting.endedAt,
				state: meeting.state,
				segmentCount: meeting.segments.length,
				hasMinutes: !!meeting.minutes,
				actionCount: meeting.minutes?.items.filter(item => item.kind === 'action').length ?? 0,
				searchableText: [
					meeting.title,
					meeting.host,
					meeting.notes,
					...meeting.segments.map(s => s.speaker + ' ' + s.text),
					...(meeting.minutes?.items.map(i => i.text) ?? []),
				].join(' ').toLocaleLowerCase(),
			}));
			const remote: MeetingEntry[] = this.channelMeetings.read(reader).map(entry => ({
				kind: 'channel',
				key: `channel:${entry.ref.channelId}:${entry.ref.meetingId}`,
				ref: entry.ref,
				channelName: entry.channelName,
				spaceName: entry.spaceName,
				info: entry.info,
				searchableText: [entry.info.title, entry.info.host, entry.channelName, entry.spaceName].join(' ').toLocaleLowerCase(),
			}));
			return [...locals, ...remote].sort((a, b) => {
				const aLive = a.kind === 'local' ? a.state !== 'ended' : a.info.state !== 'ended';
				const bLive = b.kind === 'local' ? b.state !== 'ended' : b.info.state !== 'ended';
				if (aLive !== bLive) return aLive ? -1 : 1;
				const aTime = a.kind === 'local' ? a.startedAt : a.info.startedAt;
				const bTime = b.kind === 'local' ? b.startedAt : b.info.startedAt;
				return bTime - aTime;
			});
		});

		this.activeMeeting = derived<ActiveMeetingSummary | undefined>(reader => {
			const recordingId = this.localMeetings.activeRecordingId.read(reader);
			if (recordingId) {
				const meeting = this.localMeetings.meetings.read(reader).find(m => m.id === recordingId);
				if (meeting && meeting.state !== 'ended') {
					return {
						kind: 'local',
						id: meeting.id,
						title: meeting.title,
						state: meeting.state,
						startedAt: meeting.startedAt,
					};
				}
			}
			const state = callState.read(reader);
			if (state && (state.connection === 'connecting' || state.connection === 'connected' || state.connection === 'reconnecting')) {
				const space = channelSpace.read(reader);
				const channelName = state.channelId ? space?.channels.find(c => c.id === state.channelId)?.name : undefined;
				return {
					kind: 'channel',
					channelId: state.channelId,
					channelName,
					title: channelName
						? localize('meetings.call.channelTitle', '#{0} Call', channelName)
						: localize('meetings.call.activeTitle', 'Active Call'),
					state: state.connection,
					muted: state.muted,
					participants: state.participants.length,
				};
			}
			return undefined;
		});

		const activeKey = ActiveMeetingContext.bindTo(contexts);
		const syncActive = () => {
			activeKey.set(!!this.activeMeeting.get());
			this.changed.fire();
		};
		this._register(this.localMeetings.onDidChange(syncActive));
		if (this.calls) {
			this._register(this.calls.onDidChange(syncActive));
		}
		if (this.channels) {
			this._register(this.channels.onDidChange(() => {
				if (!this.channels?.space) {
					this.channelMeetings.set([], undefined);
					this.channelError.set(undefined, undefined);
				} else {
					void this.refreshChannelMeetings();
				}
				this.changed.fire();
			}));
		}
		syncActive();
	}

	get canCall(): boolean {
		return !!this.calls && this.calls.canStart !== false;
	}

	get canManageSpace(): boolean {
		return !!this.channels && !this.channels.busy;
	}

	get hasSpace(): boolean {
		return !!this.channels?.space;
	}

	get spaceName(): string | undefined {
		return this.channels?.space?.name;
	}

	get spaceRole(): ChannelRole | undefined {
		const space = this.channels?.space;
		return space?.members.find(member => member.id === space.memberId)?.role;
	}

	get spaceChannels(): readonly SpaceChannelSummary[] {
		const space = this.channels?.space;
		if (!space) return [];
		return space.channels
			.filter(channel => !isArchivedDirect(channel) && (!channel.memberIds || channel.memberIds.includes(space.memberId)))
			.map(channel => ({ id: channel.id, name: channel.name, direct: !!channel.direct }));
	}

	get lastCallServerUrl(): string | undefined {
		return this.channels?.space?.serverUrl || this.storage.get(lastCallServerKey, StorageScope.PROFILE) || undefined;
	}

	async refreshChannelMeetings(): Promise<void> {
		const space = this.channels?.space;
		if (!space || !this.calls?.meetingHistory) {
			this.channelMeetings.set([], undefined);
			this.channelError.set(undefined, undefined);
			return;
		}
		if (!this.spaceWatch.value && this.channels) {
			this.spaceWatch.value = this.channels.watch();
		}
		const epoch = ++this.refreshEpoch;
		this.loadingChannels.set(true, undefined);
		this.channelError.set(undefined, undefined);
		try {
			const accessible = space.channels.filter(c => !c.memberIds || c.memberIds.includes(space.memberId));
			const results = await Promise.allSettled(accessible.map(async channel => {
				const page = await this.calls!.meetingHistory!({
					serverUrl: space.serverUrl,
					spaceId: space.id,
					channelId: channel.id,
					meetingId: null,
					before: 0,
					after: 0,
				});
				return page.meetings.map((info): CachedChannelMeeting => ({
					ref: {
						serverUrl: space.serverUrl,
						spaceId: space.id,
						channelId: channel.id,
						meetingId: info.id,
						memberId: space.memberId,
					},
					channelName: channel.name,
					spaceName: space.name,
					info,
				}));
			}));
			if (this.isDisposed || epoch !== this.refreshEpoch) return;
			const collected: CachedChannelMeeting[] = [];
			let failed = 0;
			for (const result of results) {
				if (result.status === 'fulfilled') collected.push(...result.value);
				else failed += 1;
			}
			this.channelMeetings.set(collected, undefined);
			if (failed > 0 && !collected.length) {
				this.channelError.set(localize('meetings.channelLoadError', 'Could not load space meetings. Check your connection and try again.'));
			}
		} catch (error) {
			if (!this.isDisposed && epoch === this.refreshEpoch) {
				this.channelError.set(toErrorMessage(error), undefined);
			}
		} finally {
			if (!this.isDisposed && epoch === this.refreshEpoch) {
				this.loadingChannels.set(false, undefined);
				this.changed.fire();
			}
		}
	}

	openCatalog(source?: unknown): void {
		this.selected.set(undefined, undefined);
		this.customViews.showCustomView(MEETINGS_VIEW_ID, {
			preserveFocus: entryOpenOptions(source)?.preserveFocus,
			source: source === 'restore' ? source : undefined,
		});
		if (this.channels?.space) {
			void this.refreshChannelMeetings();
		}
	}

	async openMeeting(target: SelectedMeeting, source?: unknown): Promise<void> {
		this.selected.set(target, undefined);
		if (this.customViews.activeCustomView.get()?.id === MEETINGS_VIEW_ID) {
			this.customViews.hideCustomView();
		}
		await this.commands.executeCommand(SHOW_MEETING_WORKSPACE_COMMAND, source);
	}

	openLocalMeeting(id: string, source?: unknown): Promise<void> {
		return this.openMeeting({ kind: 'local', id }, source);
	}

	openChannelMeeting(ref: MeetingReference, title: string, channelName: string, source?: unknown): Promise<void> {
		return this.openMeeting({ kind: 'channel', ref, title, channelName }, source);
	}

	async openActiveMeeting(): Promise<void> {
		const active = this.activeMeeting.get();
		if (!active) {
			this.openCatalog();
			return;
		}
		if (active.kind === 'local') {
			await this.openLocalMeeting(active.id);
		} else {
			await this.openMeeting({ kind: 'liveCall', channelId: active.channelId, channelName: active.channelName, title: active.title });
		}
	}

	async startLocalMeeting(title?: string, targetWindow?: Window & typeof globalThis, autoRecord = false): Promise<LocalMeeting> {
		const meeting = this.localMeetings.create(title);
		await this.openLocalMeeting(meeting.id);
		if (autoRecord && targetWindow && this.localMeetings.canRecordAudio) {
			void this.localMeetings.startRecording(meeting.id, targetWindow);
		}
		return meeting;
	}

	async startOrJoinCall(deployment: CallDeployment, channelId?: string): Promise<void> {
		if (!this.calls) throw new Error(localize('meetings.callsUnavailable', 'Calls are only available in the desktop app.'));
		if (deployment.type === 'server') {
			this.storage.store(lastCallServerKey, deployment.url, StorageScope.PROFILE, StorageTarget.USER);
		}
		await this.calls.start(deployment);
		const channelName = channelId ? this.channels?.space?.channels.find(c => c.id === channelId)?.name : undefined;
		await this.openMeeting({
			kind: 'liveCall',
			channelId: channelId ?? this.calls.state?.channelId,
			channelName,
			title: channelName ? localize('meetings.call.channelTitle', '#{0} Call', channelName) : localize('meetings.call.activeTitle', 'Active Call'),
		});
	}

	async joinChannelCall(channelId: string): Promise<void> {
		if (!this.calls || this.calls.canStart === false) {
			throw new Error(localize('meetings.callsUnavailable', 'Calls are only available in the desktop app.'));
		}
		const space = this.channels?.space;
		const channel = space?.channels.find(entry => entry.id === channelId);
		if (!this.channels || !space || !channel) {
			throw new Error(localize('meetings.channelUnavailable', 'This channel is no longer available.'));
		}
		if (this.calls.state && this.calls.state.connection !== 'ended' && this.calls.state.connection !== 'failed') {
			throw new Error(localize('meetings.leaveCallFirst', 'Leave the current call before joining another room.'));
		}
		const access = await this.channels.call({ spaceId: space.id, channelId, serverUrl: space.serverUrl });
		await this.startOrJoinCall({ type: 'invitation', url: access.serverUrl, credential: access.credential }, channelId);
	}

	async createCallInvite(): Promise<CallInvitation> {
		if (!this.calls || !this.calls.state || ['ended', 'failed'].includes(this.calls.state.connection)) {
			throw new Error(localize('meetings.noActiveRoom', 'Start a call room before creating an invite.'));
		}
		if (this.calls.state.channelId) {
			throw new Error(localize('meetings.channelInviteNote', 'Channel calls inherit Space membership. Invite people to the Team Space instead.'));
		}
		return this.calls.invite();
	}

	async connectSpace(params: ChannelConnect): Promise<void> {
		if (!this.channels) throw new Error(localize('meetings.spaceUnavailable', 'Team Space requires a connected Ash backend.'));
		if (params.type === 'create') {
			this.storage.store(lastCallServerKey, params.serverUrl, StorageScope.PROFILE, StorageTarget.USER);
		}
		await this.channels.connect(params);
		if (this.channels.space) {
			void this.refreshChannelMeetings();
		}
		this.changed.fire();
	}

	async createSpaceChannel(name: string): Promise<string | undefined> {
		const space = this.channels?.space;
		if (!this.channels || !space) throw new Error(localize('meetings.spaceUnavailable', 'Team Space requires a connected Ash backend.'));
		const before = new Set(space.channels.map(channel => channel.id));
		await this.channels.edit({ type: 'create', name });
		const created = this.channels.space?.channels.find(channel => !before.has(channel.id));
		this.changed.fire();
		return created?.id;
	}

	async inviteSpaceMember(name: string, role: ChannelRole): Promise<ChannelInvitation | undefined> {
		if (!this.channels?.space) throw new Error(localize('meetings.spaceUnavailable', 'Team Space requires a connected Ash backend.'));
		return this.channels.invite(name, role);
	}

	async getSpaceSignInKey(): Promise<ChannelInvitation | undefined> {
		return this.channels?.signInKey();
	}

	async disconnectSpace(): Promise<void> {
		if (!this.channels) return;
		await this.channels.disconnect();
		this.changed.fire();
	}

	async toggleActivePauseOrMute(targetWindow: Window & typeof globalThis): Promise<void> {
		const active = this.activeMeeting.get();
		if (!active) return;
		if (active.kind === 'local') {
			if (active.state === 'recording') await this.localMeetings.pauseRecording(active.id);
			else await this.localMeetings.resumeRecording(active.id, targetWindow);
		} else if (this.calls?.state) {
			await this.calls.mute(!this.calls.state.muted);
		}
	}

	async stopOrLeaveActive(): Promise<void> {
		const active = this.activeMeeting.get();
		if (!active) return;
		if (active.kind === 'local') {
			await this.localMeetings.stopRecording(active.id);
		} else if (this.calls) {
			await this.calls.leave();
		}
	}

	async openSpaceManagement(): Promise<void> {
		await this.commands.executeCommand('sessions.discussions.showSpace');
	}

	async openDictationSettings(): Promise<void> {
		await this.commands.executeCommand('workbench.action.openSettings', 'dictation');
	}
}
