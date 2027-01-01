import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'mocha';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ICallService, type LocalMeetingSummaryQuery, type MeetingInfo, type MeetingSummaryQuery } from '../../../../../platform/call/common/callService.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { IChannelService, type ChannelSpace } from '../../../../../platform/collab/common/channelService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { MeetingMinutesSettings, type MinutesGeneration } from '../../../../../workbench/contrib/call/common/meetingMinutes.js';
import { TestConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { TestNotificationService } from '../../../../../workbench/services/notification/test/common/testNotificationService.js';
import { LocalMeetingsService } from '../../browser/localMeetingsService.js';
import { registerChannelMinutesOnEnd } from '../../../../../workbench/contrib/call/browser/meetingMinutesOnEnd.js';
import { registerLocalMinutesOnEnd } from '../../browser/meetingMinutesOnEnd.js';
import { ILocalMeetingsService } from '../../browser/meetings.js';

function fixture(store: DisposableStore, generation?: MinutesGeneration, disabled = false) {
	const services = store.add(new InstantiationService());
	const config = store.add(new TestConfigurationService({
		source: JSON.stringify({
			[MeetingMinutesSettings.generation]: generation, [MeetingMinutesSettings.language]: 'zh-CN',
			[MeetingMinutesSettings.template]: 'actions', [ChatAIDisabledSettingId]: disabled,
		})
	}));
	const space: ChannelSpace = {
		id: 'space', name: 'Team', serverUrl: 'https://example.test', revision: 1, memberId: 'me',
		members: [{ id: 'me', name: 'Sam', role: 'owner' }], channels: [{ id: 'room', name: 'Room' }],
	};
	const info: MeetingInfo = {
		id: 'meeting', ordinal: 1, title: 'Sync', host: 'Sam', hostId: 'me', hostRevision: 1, startedAt: 1, endedAt: 2, state: 'ended',
		confirmed: true, canManage: true, canRead: true, pending: 0, failure: false,
	};
	const state = { confirmed: false, prompts: 0, info, space, saved: false, minutesAllowed: true, onPrompt: () => { } };
	const changed = store.add(new Emitter<void>());
	const ended = store.add(new Emitter<{ channelId: string; meetingId: string; }>());
	const localQueries: LocalMeetingSummaryQuery[] = [];
	const channelQueries: MeetingSummaryQuery[] = [];
	const calls: Partial<ICallService> = {
		onDidEndMeeting: ended.event,
		async summarizeLocalMeeting(query) {
			localQueries.push(query);
			return { version: 1, createdAt: 3, fromSequence: 1, throughSequence: 2, items: [] };
		},
		async meetingHistory(query) {
			const sequence = query.after ? 35 : 21;
			return {
				permissions: { revision: 1, transcription: true, minutes: state.minutesAllowed, questions: true, sharing: true },
				readerId: 'me', meetings: [state.info], hasMore: !query.after,
				segments: [{ sequence, startMs: 10, endMs: 20, speaker: 'Sam', text: 'Go', memberId: 'me' }],
				minutes: state.saved ? { version: 1, createdAt: 3, fromSequence: 21, throughSequence: 35, items: [] } : undefined,
			};
		},
		async summarizeMeeting(query) {
			channelQueries.push(query);
			return { ...query, createdAt: 3, version: 1, items: [] };
		},
	};
	services.registerInstance(IStorageService, store.add(new InMemoryStorageService()));
	services.registerInstance(IConfigurationService, config);
	services.registerInstance(ICallService, calls as ICallService);
	services.registerInstance(IChannelService, { get space() { return state.space; }, onDidChange: changed.event } as IChannelService);
	const dialogs: Partial<IDialogService> = { async confirm() { state.prompts++; state.onPrompt(); return { confirmed: state.confirmed }; } };
	services.registerInstance(IDialogService, dialogs as IDialogService);
	services.registerInstance(INotificationService, store.add(new TestNotificationService()));
	services.registerInstance(IProgressService, { _serviceBrand: undefined, withProgress: (_, task) => task({ report() { } }) });
	const local = store.add(services.createInstance(LocalMeetingsService));
	services.registerInstance(ILocalMeetingsService, local);
	store.add(services.invokeFunction(registerLocalMinutesOnEnd));
	store.add(services.invokeFunction(registerChannelMinutesOnEnd));
	return { state, local, localQueries, channelQueries, changed, endChannel: () => ended.fire({ channelId: 'room', meetingId: 'meeting' }) };
}

test('end prompts by default, declining sends nothing, and manual generation uses the selected range and options', async () => {
	using store = new DisposableStore();
	const { local, state, localQueries } = fixture(store);
	const { id } = local.create('Sync');
	local.addSegments(id, 'First\nLast');
	await local.stopRecording(id);
	await local.stopRecording(id);
	assert.equal(state.prompts, 1);
	assert.equal(localQueries.length, 0);
	await local.generateMinutes(id, 2, 2, new AbortController().signal);
	assert.deepEqual(localQueries[0].segments.map(s => s.text), ['Last']);
	assert.deepEqual(localQueries[0].options, { language: 'zh-CN', template: 'actions' });
});

test('automatic minutes run once for the completed transcript and never replace existing minutes', async () => {
	using store = new DisposableStore();
	const { local, state, localQueries } = fixture(store, 'automatic');
	await local.stopRecording(local.create().id);
	const { id } = local.create('Sync');
	local.addSegments(id, 'First\nLast');
	await local.stopRecording(id);
	await local.stopRecording(id);
	assert.equal(local.get(id)?.minutes?.version, 1);
	const second = local.create('Already summarized');
	local.addSegments(second.id, 'Earlier');
	await local.generateMinutes(second.id, 1, 1, new AbortController().signal);
	await local.stopRecording(second.id);
	assert.equal(state.prompts, 0);
	assert.equal(localQueries.length, 2);
	assert.deepEqual(localQueries[0].segments.map(s => s.text), ['First', 'Last']);
});

test('manual mode and disabled AI suppress both local and channel generation on end', async () => {
	for (const disabled of [false, true]) {
		using store = new DisposableStore();
		const { local, state, localQueries, channelQueries, endChannel } = fixture(store, disabled ? 'automatic' : 'manual', disabled);
		const { id } = local.create();
		local.addSegments(id, 'First');
		await local.stopRecording(id);
		endChannel();
		await delay(0);
		assert.equal(state.prompts, 0);
		assert.deepEqual([localQueries, channelQueries], [[], []]);
	}
});

test('channel minutes require current management and read access and include the final page', async () => {
	using store = new DisposableStore();
	const { state, channelQueries, endChannel } = fixture(store);
	state.confirmed = true;
	const { info } = state;
	for (const denied of [{ canManage: false }, { hostId: 'another' }, { canRead: false }, { state: 'paused' as const }]) {
		state.info = { ...info, ...denied };
		endChannel();
		await delay(0);
	}
	state.info = info;
	state.saved = true;
	endChannel();
	await delay(0);
	assert.equal(state.prompts, 0);
	state.saved = false;
	endChannel();
	await delay(0);
	assert.equal(state.prompts, 1);
	assert.deepEqual(channelQueries, [{
		serverUrl: state.space.serverUrl, spaceId: 'space', channelId: 'room', meetingId: 'meeting',
		fromSequence: 21, throughSequence: 35, expectedVersion: 0, options: { language: 'zh-CN', template: 'actions' },
	}]);
});

test('losing channel membership while confirming prevents the channel transcript from being sent', async () => {
	using store = new DisposableStore();
	const { state, channelQueries, endChannel, changed } = fixture(store);
	state.confirmed = true;
	state.onPrompt = () => {
		state.space = { ...state.space, members: [] };
		changed.fire();
	};
	endChannel();
	await delay(0);
	endChannel();
	await delay(0);
	assert.equal(state.prompts, 1);
	assert.deepEqual(channelQueries, []);
});

test('a delegated host uses their own automatic generation, language and template settings', async () => {
	using store = new DisposableStore();
	const { state, endChannel, channelQueries } = fixture(store, 'automatic');
	state.space = { ...state.space, members: [{ id: 'me', name: 'Sam', role: 'viewer' }] };
	endChannel();
	await delay(0);
	assert.equal(state.prompts, 0);
	assert.equal(channelQueries.length, 1);
	assert.deepEqual(channelQueries[0].options, { language: 'zh-CN', template: 'actions' });
});

test('room policy suppresses prompts and automatic minutes for a delegated host without changing personal defaults', async () => {
	for (const generation of ['ask', 'automatic'] as const) {
		using store = new DisposableStore();
		const { state, endChannel, channelQueries } = fixture(store, generation);
		state.space = { ...state.space, members: [{ id: 'me', name: 'Sam', role: 'editor' }] };
		state.confirmed = true;
		state.minutesAllowed = false;
		endChannel();
		await delay(0);
		assert.equal(state.prompts, 0);
		assert.equal(channelQueries.length, 0);
		state.minutesAllowed = true;
		endChannel();
		await delay(0);
		assert.equal(state.prompts, generation === 'ask' ? 1 : 0);
		assert.equal(channelQueries.length, 1);
	}
});
