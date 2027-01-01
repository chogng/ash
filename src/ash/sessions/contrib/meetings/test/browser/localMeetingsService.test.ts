import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { ICallService, type CallDeployment, type CallState, type LocalMeetingQuestion, type LocalMeetingSummaryQuery, type MeetingMinutes, type MeetingNote } from '../../../../../platform/call/common/callService.js';
import { IChannelService, type ChannelSpace } from '../../../../../platform/collab/common/channelService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ChatSpeechToTextState, IChatSpeechToTextService, type ChatDictationSurface, type IChatDictationTranscript } from '../../../../../workbench/contrib/chat/browser/speechToText/chatSpeechToTextService.js';
import { ICustomViewService } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { TestConfigurationService as WorkbenchConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { LocalMeetingsService } from '../../browser/localMeetingsService.js';
import { formatCallInvitation, ILocalMeetingsService, isValidCollabServerUrl, parseCallInvitation, parseSpaceInvitation, parseTranscriptLines } from '../../browser/meetings.js';
import { MeetingsService } from '../../browser/meetingsService.js';

function createMockSpeech() {
	const onDidChangeState = new Emitter<ChatSpeechToTextState>();
	const onDidUpdateTranscript = new Emitter<IChatDictationTranscript>();
	let state = ChatSpeechToTextState.Idle;
	let busy = false;
	let currentSurface: ChatDictationSurface = 'meeting';
	let latestText = '';
	const service: IChatSpeechToTextService = {
		_serviceBrand: undefined,
		onDidChangeState: onDidChangeState.event,
		get state() { return state; },
		get isBusy() { return busy; },
		get currentSurface() { return currentSurface; },
		isConfigured: true,
		onDidUpdateTranscript: onDidUpdateTranscript.event,
		showTranscriptWhileDictating: true,
		analyserNode: undefined,
		async switchMicrophone() { return undefined; },
		onDidChangePreparingModel: Event.None,
		isPreparingModel: false,
		onDidChangeDownloadingModel: Event.None,
		isDownloadingModel: false,
		async start(_window, surface = 'chat') {
			currentSurface = surface;
			busy = true;
			state = ChatSpeechToTextState.Recording;
			onDidChangeState.fire(state);
		},
		async stopAndTranscribe() {
			busy = false;
			state = ChatSpeechToTextState.Idle;
			onDidChangeState.fire(state);
			return latestText;
		},
		async cancel() {
			busy = false;
			state = ChatSpeechToTextState.Idle;
			onDidChangeState.fire(state);
		},
		currentBackend: 'local',
		logDictationAccuracy() { },
	};
	return {
		service,
		emit(text: string, finalizedText: string) {
			latestText = text;
			onDidUpdateTranscript.fire({ text, finalizedText });
		},
		dispose() {
			onDidChangeState.dispose();
			onDidUpdateTranscript.dispose();
		},
		[Symbol.dispose]() {
			this.dispose();
		},
	};
}

suite('LocalMeetingsService', () => {
	test('room and space invitation helpers parse single-line links, JSON, and two-line formats safely', () => {
		const key = 'a'.repeat(64);
		const formatted = formatCallInvitation({ url: 'https://collab.example.com', credential: key });
		assert.equal(formatted, `ash://call?url=https%3A%2F%2Fcollab.example.com&key=${key}`);
		assert.deepEqual(parseCallInvitation(formatted), { url: 'https://collab.example.com', credential: key });
		assert.deepEqual(parseCallInvitation(JSON.stringify({ url: 'http://127.0.0.1:8421/', credential: key })), { url: 'http://127.0.0.1:8421', credential: key });
		assert.deepEqual(parseCallInvitation(`https://collab.example.com\n${key}`), { url: 'https://collab.example.com', credential: key });
		assert.equal(parseCallInvitation(`http://collab.example.com\n${key}`), undefined);
		assert.equal(parseCallInvitation(`https://user:pass@collab.example.com\n${key}`), undefined);
		assert.equal(parseCallInvitation(`https://collab.example.com\nshortkey`), undefined);
		assert.equal(isValidCollabServerUrl('https://collab.example.com/'), true);
		assert.equal(isValidCollabServerUrl('http://127.0.0.1:8421/'), true);
		assert.equal(isValidCollabServerUrl('http://example.com/'), false);

		assert.deepEqual(parseSpaceInvitation(`ash://space?url=${encodeURIComponent('https://collab.example.com')}&key=${key}`), { serverUrl: 'https://collab.example.com', credential: key });
		assert.deepEqual(parseSpaceInvitation(JSON.stringify({ serverUrl: 'https://collab.example.com', credential: key })), { serverUrl: 'https://collab.example.com', credential: key });
	});

	test('parseTranscriptLines separates speaker names and timestamps without breaking URLs', () => {
		const parsed = parseTranscriptLines([
			'[01:12] Alice: Cut the release branch today.',
			'Bob: Check https://example.com/ci before tagging.',
			'Plain note line without prefix',
		].join('\n'), 'You');
		assert.deepEqual(parsed, [
			{ speaker: 'Alice', text: 'Cut the release branch today.' },
			{ speaker: 'Bob', text: 'Check https://example.com/ci before tagging.' },
			{ speaker: 'You', text: 'Plain note line without prefix' },
		]);
	});

	test('records live microphone transcripts, tracks pause gaps, and generates local AI minutes and Q&A', async () => {
		using storage = new InMemoryStorageService();
		using configuration = new WorkbenchConfigurationService();
		using speech = createMockSpeech();
		const summarizeCalls: LocalMeetingSummaryQuery[] = [];
		const askCalls: LocalMeetingQuestion[] = [];
		const calls: Partial<ICallService> = {
			_serviceBrand: undefined,
			canStart: true,
			onDidChange: Event.None,
			onDidChangeScreens: Event.None,
			screens: [],
			screenError: undefined,
			state: undefined,
			async summarizeLocalMeeting(query): Promise<MeetingMinutes> {
				summarizeCalls.push(query);
				return {
					version: query.expectedVersion + 1,
					createdAt: 123456,
					fromSequence: query.segments[0].sequence,
					throughSequence: query.segments.at(-1)!.sequence,
					items: [
						{ kind: 'summary', text: 'Agreed to release Friday.', sources: [query.segments[0].sequence] },
						{ kind: 'action', text: 'Run CI check.', sources: [query.segments.at(-1)!.sequence] },
					],
				};
			},
			async askLocalMeeting(query): Promise<readonly MeetingNote[]> {
				askCalls.push(query);
				return [{ kind: 'summary', text: 'Release is scheduled for Friday.', sources: [query.segments[0].sequence] }];
			},
		};
		using services = new InstantiationService();
		services.registerInstance(IStorageService, storage);
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IChatSpeechToTextService, speech.service);
		services.registerInstance(ICallService, calls as ICallService);

		using local = services.createInstance(LocalMeetingsService);
		const created = local.create('Weekly Sync');
		assert.equal(created.title, 'Weekly Sync');
		assert.equal(created.state, 'idle');

		await local.startRecording(created.id, globalThis as unknown as Window & typeof globalThis);
		assert.equal(local.activeRecordingId.get(), created.id);
		assert.equal(local.get(created.id)?.state, 'recording');

		speech.emit('Ship the release Friday', 'Ship the release Friday');
		assert.equal(local.get(created.id)?.segments.length, 1);
		assert.equal(local.get(created.id)?.segments[0].text, 'Ship the release Friday');

		speech.emit('Ship the release Friday and run CI', 'Ship the release Friday');
		assert.equal(local.liveTranscript.get(), 'and run CI');

		await local.pauseRecording(created.id);
		assert.equal(local.activeRecordingId.get(), undefined);
		assert.equal(local.get(created.id)?.state, 'paused');
		assert.equal(local.get(created.id)?.segments.length, 2);
		assert.equal(local.get(created.id)?.segments[1].text, 'and run CI');

		await local.stopRecording(created.id);
		const ended = local.get(created.id)!;
		assert.equal(ended.state, 'ended');
		assert.ok(ended.endedAt >= ended.startedAt);

		const minutes = await local.generateMinutes(created.id, 1, 2, new AbortController().signal);
		assert.equal(summarizeCalls.length, 1);
		assert.equal(minutes.version, 1);
		assert.equal(local.get(created.id)?.minutes?.items.length, 2);

		const answer = await local.ask(created.id, 'When is the release?', 1, 2, new AbortController().signal);
		assert.equal(askCalls.length, 1);
		assert.equal(answer[0].text, 'Release is scheduled for Friday.');

		const claimed = local.claimAction(created.id, 1, 1, 'claim-1');
		assert.equal(claimed.length, 1);
		assert.equal(claimed[0].started, false);
		const started = local.markActionStarted(created.id, 1, 1, 'claim-1');
		assert.equal(started[0].started, true);
		assert.equal(local.releaseAction(created.id, 1, 1).length, 1);

		local.rename(created.id, 'Friday Release Sync');
		local.updateNotes(created.id, 'Agenda note');
		assert.equal(local.get(created.id)?.title, 'Friday Release Sync');
		assert.equal(local.get(created.id)?.notes, 'Agenda note');

		await local.delete(created.id);
		assert.equal(local.get(created.id), undefined);
	});

	test('only a deliberate end emits the final transcript, including pending speech', async () => {
		using services = new InstantiationService();
		using storage = new InMemoryStorageService();
		using configuration = new WorkbenchConfigurationService();
		using speech = createMockSpeech();
		services.registerInstance(IStorageService, storage);
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IChatSpeechToTextService, speech.service);
		using local = services.createInstance(LocalMeetingsService);
		const ended: string[][] = [];
		using watch = local.onDidEndMeeting(meeting => ended.push(meeting.segments.map(segment => segment.text)));
		const { id } = local.create();
		await local.startRecording(id, globalThis as unknown as Window & typeof globalThis);
		speech.emit('First part', 'First part');
		await local.pauseRecording(id);
		assert.deepEqual(ended, []);
		await local.resumeRecording(id, globalThis as unknown as Window & typeof globalThis);
		speech.emit('Pending phrase', '');
		await local.stopRecording(id);
		await local.stopRecording(id);
		assert.deepEqual(ended, [['First part', 'Pending phrase']]);
	});

	test('recovers an interrupted recording to paused and normalizes legacy unrecorded drafts to idle', () => {
		using storage = new InMemoryStorageService();
		using configuration = new WorkbenchConfigurationService();
		storage.store('sessions.meetings.local.v1', JSON.stringify([{
			id: 'm1',
			title: 'Interrupted',
			host: 'You',
			createdAt: 1000,
			startedAt: 1000,
			endedAt: 0,
			state: 'recording',
			segments: [],
			gaps: [],
			claims: [],
			notes: '',
		}, {
			id: 'm2',
			title: 'Legacy Unrecorded',
			host: 'You',
			createdAt: 2000,
			startedAt: 2000,
			endedAt: 0,
			state: 'paused',
			segments: [],
			gaps: [],
			claims: [],
			notes: '',
		}]), StorageScope.PROFILE, StorageTarget.MACHINE);
		using services = new InstantiationService();
		services.registerInstance(IStorageService, storage);
		services.registerInstance(IConfigurationService, configuration);
		using local = services.createInstance(LocalMeetingsService);
		assert.equal(local.get('m1')?.state, 'paused');
		assert.equal(local.get('m2')?.state, 'idle');
	});

	test('startLocalMeeting opens an idle meeting without auto-recording and reverts failed first capture to idle', async () => {
		using storage = new InMemoryStorageService();
		using configuration = new WorkbenchConfigurationService();
		using contexts = new ContextKeyService();
		let startCalls = 0;
		const speech = createMockSpeech();
		const failingSpeech: IChatSpeechToTextService = {
			...speech.service,
			async start() {
				startCalls += 1;
				throw new Error('Microphone permission denied');
			},
		};
		const customViews: Partial<ICustomViewService> = {
			_serviceBrand: undefined,
			activeCustomView: observableValue('activeCustomView', undefined),
			activeCustomViewOpen: observableValue('activeCustomViewOpen', undefined),
			showCustomView() { },
			hideCustomView() { },
		};
		const commands: Partial<ICommandService> = {
			_serviceBrand: undefined,
			async executeCommand<T = unknown>(): Promise<T> { return undefined as T; },
		};
		using services = new InstantiationService();
		services.registerInstance(IStorageService, storage);
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IContextKeyService, contexts);
		services.registerInstance(IChatSpeechToTextService, failingSpeech);
		services.registerInstance(ICustomViewService, customViews as ICustomViewService);
		services.registerInstance(ICommandService, commands as ICommandService);
		using local = services.createInstance(LocalMeetingsService);
		services.registerInstance(ILocalMeetingsService, local);
		using meetings = services.createInstance(MeetingsService);

		try {
			assert.equal(local.canRecordAudio, true);
			const created = await meetings.startLocalMeeting('Planning');
			assert.equal(created.state, 'idle');
			assert.equal(startCalls, 0);
			assert.equal(local.activeRecordingId.get(), undefined);
			assert.equal(meetings.activeMeeting.get(), undefined);

			await local.startRecording(created.id, globalThis as unknown as Window & typeof globalThis);
			assert.equal(startCalls, 1);
			assert.equal(local.get(created.id)?.state, 'idle');
			assert.equal(local.recordingError.get(), 'Microphone permission denied');
		} finally {
			speech.dispose();
		}
	});

	test('MeetingsService joins Space channel calls directly and creates standalone room invites', async () => {
		using storage = new InMemoryStorageService();
		using configuration = new WorkbenchConfigurationService();
		using contexts = new ContextKeyService();
		const callChanged = new Emitter<void>();
		const channelChanged = new Emitter<void>();
		using _emitters = toDisposable(() => { callChanged.dispose(); channelChanged.dispose(); });
		const startedDeployments: CallDeployment[] = [];
		const muteCalls: boolean[] = [];
		const executedCommands: string[] = [];
		let callState: CallState | undefined;
		const key = 'b'.repeat(64);
		const calls: Partial<ICallService> = {
			_serviceBrand: undefined,
			canStart: true,
			onDidChange: callChanged.event,
			onDidChangeScreens: Event.None,
			screens: [],
			screenError: undefined,
			get state() { return callState; },
			async start(deployment) {
				startedDeployments.push(deployment);
				callState = {
					channelId: deployment.type === 'invitation' && deployment.credential === key ? 'ch-1' : undefined,
					connection: 'connected',
					muted: true,
					deafened: false,
					microphoneAllowed: true,
					canManage: true,
					screenSharing: false,
					screenAllowed: true,
					participants: [],
					documents: [],
					error: null,
				};
				callChanged.fire();
			},
			async mute(muted) {
				muteCalls.push(muted);
				if (callState) {
					callState = { ...callState, muted };
					callChanged.fire();
				}
			},
			async invite() {
				return { url: 'https://collab.example.com', credential: 'c'.repeat(64) };
			},
			async leave() {
				callState = undefined;
				callChanged.fire();
			},
		};
		const space: ChannelSpace = {
			id: 'sp-1',
			name: 'Core Team',
			serverUrl: 'https://collab.example.com',
			revision: 1,
			memberId: 'mem-1',
			members: [{ id: 'mem-1', name: 'Alice', role: 'owner' }],
			channels: [
				{ id: 'ch-1', name: 'general' },
				{ id: 'ch-archived', name: 'Old DM', direct: true, memberIds: ['mem-1'] },
			],
		};
		const channels: Partial<IChannelService> = {
			_serviceBrand: undefined,
			space,
			error: undefined,
			busy: false,
			onDidChange: channelChanged.event,
			watch: () => Disposable.None,
			async call(ref) {
				return { serverUrl: ref.serverUrl, resourceId: 'channel-call-' + ref.channelId, credential: key };
			},
		};
		const customViews: Partial<ICustomViewService> = {
			_serviceBrand: undefined,
			activeCustomView: observableValue('activeCustomView', undefined),
			activeCustomViewOpen: observableValue('activeCustomViewOpen', undefined),
			showCustomView() { },
			hideCustomView() { },
		};
		const commands: Partial<ICommandService> = {
			_serviceBrand: undefined,
			async executeCommand<T = unknown>(id: string): Promise<T> {
				executedCommands.push(id);
				return undefined as T;
			},
		};
		using services = new InstantiationService();
		services.registerInstance(IStorageService, storage);
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IContextKeyService, contexts);
		services.registerInstance(ICallService, calls as ICallService);
		services.registerInstance(IChannelService, channels as IChannelService);
		services.registerInstance(ICustomViewService, customViews as ICustomViewService);
		services.registerInstance(ICommandService, commands as ICommandService);
		using local = services.createInstance(LocalMeetingsService);
		services.registerInstance(ILocalMeetingsService, local);
		using meetings = services.createInstance(MeetingsService);

		assert.deepEqual(meetings.spaceChannels, [{ id: 'ch-1', name: 'general', direct: false }]);
		assert.equal(meetings.spaceRole, 'owner');
		assert.equal(meetings.lastCallServerUrl, 'https://collab.example.com');

		await meetings.joinChannelCall('ch-1');
		assert.deepEqual(startedDeployments[0], { type: 'invitation', url: 'https://collab.example.com', credential: key });
		assert.equal(meetings.selected.get()?.kind, 'liveCall');
		assert.equal(executedCommands.length, 1);
		const activeBefore = meetings.activeMeeting.get();
		assert.equal(activeBefore?.kind, 'channel');
		if (activeBefore?.kind === 'channel') {
			assert.equal(activeBefore.muted, true);
			assert.equal(activeBefore.microphoneAllowed, true);
		}
		await meetings.toggleActivePauseOrMute(globalThis as unknown as Window & typeof globalThis);
		assert.deepEqual(muteCalls, [false]);
		const activeAfter = meetings.activeMeeting.get();
		assert.equal(activeAfter?.kind, 'channel');
		if (activeAfter?.kind === 'channel') {
			assert.equal(activeAfter.muted, false);
		}
		callState = { ...callState!, microphoneAllowed: false };
		callChanged.fire();
		await meetings.toggleActivePauseOrMute(globalThis as unknown as Window & typeof globalThis);
		assert.deepEqual(muteCalls, [false]);
		await assert.rejects(() => meetings.createCallInvite(), /Channel calls inherit Space membership/);

		await calls.leave!();
		await meetings.startOrJoinCall({ type: 'server', url: 'https://rooms.example.com', administrator: 'admin-key' });
		const invite = await meetings.createCallInvite();
		assert.equal(invite.url, 'https://collab.example.com');
		assert.equal(invite.credential, 'c'.repeat(64));
	});
});
