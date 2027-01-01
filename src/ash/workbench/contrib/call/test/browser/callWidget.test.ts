import { languagePackCatalog as chineseCatalog } from '../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import type { CallDocument, CallState, ICallService } from '../../../../../platform/call/common/callService.js';
import type { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { resetNlsResolver, setNlsMessages } from '../../../../../nls.js';
import type { IEditorPane, IResourceEditorInput } from '../../../../common/editor.js';
import { DocumentTypes } from '../../../../services/documentEditor/common/documentTypes.js';
import type { IEditorService } from '../../../../services/editor/common/editorService.js';
import { TestConfigurationService } from '../../../../services/configuration/test/common/testServices.js';
import { emptyEditorServiceState } from '../../../../test/common/testEditorService.js';
import { MeetingHistory } from '../../browser/meetingWidget.js';
import { CallWidget } from '../../browser/callWidget.js';

const shared: CallDocument = { serverUrl: 'https://documents.example', roomId: 'document-1', schemaId: 'arkdown-markdown-v1', contentType: 'application/test-document', title: 'Shared notes' };

function fixture(meeting?: ICallService['meeting'], pick = (items: readonly IQuickPickItem[]) => items[0]) {
	const browser = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
	const descriptors = new Map<string, PropertyDescriptor | undefined>();
	for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) {
		descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, value: browser.window[name as 'window'] });
	}
	const changed = new Emitter<void>();
	let state: CallState = { channelId: meeting ? 'channel' : undefined, connection: 'connected', muted: true, deafened: false, microphoneAllowed: true, canManage: true, screenSharing: false, screenAllowed: true, participants: [], documents: [shared], error: null };
	const linked: CallDocument[] = [];
	const joined: CallDocument[] = [];
	const opened: IResourceEditorInput[] = [];
	const original = { resource: URI.file('/local-draft.ashdoc'), label: 'Local draft' };
	const originalCopy = { resource: original.resource, isDirty: true };
	let active: IResourceEditorInput = original;
	let panes: readonly IEditorPane[] = [{ workingCopy: originalCopy, getCollaborationDocument: () => shared, joinCollaborationDocument: async () => { throw new Error('Must not join into a local dirty file'); } } as unknown as IEditorPane];
	const calls: ICallService = {
		_serviceBrand: undefined, meeting,
		onDidChange: changed.event, onDidChangeScreens: Event.None, screens: [], screenError: undefined,
		get state() { return state; },
		start: async () => { }, mute: async () => { }, deafen: async () => { }, selectDevice: async () => { },
		screenSources: async () => [], shareScreen: async () => { }, stopScreenShare: async () => { },
		invite: async () => ({ url: '', credential: '' }), leave: async () => { }, end: async () => { },
		shareDocument: async document => { linked.push(document); },
		unshareDocument: async () => { state = { ...state, documents: [] }; changed.fire(); },
	};
	const editors: IEditorService = {
		...emptyEditorServiceState,
		get activeEditor() { return active; },
		get visibleEditorPanes() { return panes; },
		openEditor: async input => {
			opened.push(input);
			active = input;
			panes = [{ workingCopy: { resource: input.resource }, getCollaborationDocument: () => undefined, joinCollaborationDocument: async (document: CallDocument) => { joined.push(document); } } as unknown as IEditorPane];
		},
		focusActiveEditor: () => { },
	};
	const registration = DocumentTypes.registerTypes();
	registration.replace([{ id: 'test', contentType: shared.contentType, extensions: ['.ashdoc'] }]);
	const configuration = new TestConfigurationService();
	const view = new CallWidget(browser.window.document.body, undefined, calls, configuration, editors, { pick: async (items: readonly IQuickPickItem[]) => pick(items) } as IQuickInputService);
	return {
		browser, view, linked, joined, opened, originalCopy, calls,
		disconnected() { state = { ...state, connection: 'ended' }; changed.fire(); },
		setOwner(owner: boolean) { state = { ...state, canManage: owner }; changed.fire(); },
		setScreenSharing(screenSharing: boolean, error: string | null = null) { state = { ...state, screenSharing, error }; changed.fire(); },
		dispose() {
			view.dispose(); configuration.dispose(); registration.dispose(); changed.dispose(); browser.window.close();
			for (const [name, descriptor] of descriptors) {
				if (descriptor) Object.defineProperty(globalThis, name, descriptor);
				else Reflect.deleteProperty(globalThis, name);
			}
		},
	};
}

function button(view: CallWidget, name: string): HTMLButtonElement {
	const element = [...view.element.querySelectorAll('button')].find(button => button.textContent === name);
	assert.ok(element, `Missing button ${name}`);
	return element;
}
const settled = () => new Promise<void>(resolve => setImmediate(resolve));

test('Calls links references and opens a new document without touching a dirty local working copy', async () => {
	const test = fixture();
	try {
		button(test.view, 'Link current document').click();
		await settled();
		assert.deepEqual(test.linked, [{ ...shared, title: 'Local draft' }]);
		button(test.view, 'Open document').click();
		await settled();
		assert.equal(test.opened[0]?.resource.scheme, 'untitled');
		assert.equal(test.opened[0]?.contentType, shared.contentType);
		assert.equal(test.opened[0]?.initialText, undefined);
		assert.deepEqual(test.joined, [shared]);
		assert.equal(test.originalCopy.isDirty, true);
		assert.equal(test.originalCopy.resource.toString(), URI.file('/local-draft.ashdoc').toString());
		button(test.view, 'Unlink document').click();
		await settled();
		assert.equal(test.view.element.querySelectorAll('.call-document').length, 0);
		assert.equal(button(test.view, 'Link current document').disabled, false);
	} finally { test.dispose(); }
});

test('Calls exposes translated shared-document actions and keeps management controls owner-only', () => {
	const translations = chineseCatalog.bundles;
	setNlsMessages('zh-CN', translations);
	const test = fixture();
	try {
		assert.equal(button(test.view, '打开文档').getAttribute('aria-label'), '打开 Shared notes');
		assert.equal(test.view.element.querySelector('ul[aria-label="此通话中共享的文档"]')?.textContent?.includes('Shared notes'), true);
		test.setOwner(false);
		assert.equal(button(test.view, '关联当前文档').hidden, true);
		assert.equal(button(test.view, '取消文档关联').hidden, true);
		assert.equal(button(test.view, '打开文档').disabled, false);
	} finally { test.dispose(); resetNlsResolver(); }
});

test('Calls announces a stopped screen share and offers sharing again in Chinese', () => {
	setNlsMessages('zh-CN', chineseCatalog.bundles);
	const test = fixture();
	try {
		const status = test.view.element.querySelector('[role="status"]');
		const share = button(test.view, '共享屏幕');
		const stop = button(test.view, '停止共享');
		test.setScreenSharing(true);
		assert.equal(share.hidden, true);
		assert.equal(stop.hidden, false);

		test.setScreenSharing(false, 'capture backend failed');
		assert.equal(status?.textContent, '屏幕共享已停止：capture backend failed');
		assert.equal(share.hidden, false);
		assert.equal(share.disabled, false);
		assert.equal(stop.hidden, true);

		test.setScreenSharing(true);
		assert.equal(status?.textContent?.includes('屏幕共享已停止'), false);
	} finally { test.dispose(); resetNlsResolver(); }
});

const meetingInfo = {
	id: 'first', ordinal: 1, title: 'Planning', host: 'Alex', startedAt: 1, endedAt: 0,
	state: 'waiting' as const, confirmed: false, canManage: false, pending: 1, canRead: false, failure: false,
};

test('The host transfers by member ID and the room owner can reclaim without automatically resuming', async () => {
	const changes: unknown[] = [];
	const candidate = { name: 'Alex', id: 'second-alex', role: 'editor' as const };
	let hostId = 'owner';
	let revision = 0;
	let received!: () => void;
	const ready = new Promise<void>(resolve => { received = resolve; });
	const test = fixture(async action => {
		received();
		if (action.type === 'transferHost' || action.type === 'takeOver') {
			changes.push(action);
			hostId = action.type === 'transferHost' ? action.memberId : 'owner';
			revision++;
		}
		return {
			meetings: [{ ...meetingInfo, hostId, hostRevision: revision, confirmed: true, canRead: true, canManage: hostId === 'owner', state: 'paused' }],
			hostCandidates: action.type === 'hostCandidates' ? [candidate] : undefined,
			segments: [], hasMore: false,
		};
	}, items => {
		assert.equal(items[0].description, candidate.id);
		return items[0];
	});
	try {
		await ready;
		await settled();
		button(test.view, 'Transfer host').click();
		await settled();
		assert.doesNotMatch(test.view.element.textContent!, /Stop transcription|Transfer host/);
		button(test.view, 'Take over as host').click();
		await settled();
		assert.equal(button(test.view, 'Resume').disabled, false);
		assert.deepEqual(changes, [
			{ type: 'transferHost', meetingId: 'first', memberId: 'second-alex', hostRevision: 0 },
			{ type: 'takeOver', meetingId: 'first', hostRevision: 1 },
		]);
	} finally { test.dispose(); }
});

test('Meeting confirmation is explicit and a late response cannot revive a transcript after leave', async () => {
	const actions: unknown[] = [];
	let release!: () => void;
	const pending = new Promise<void>(resolve => { release = resolve; });
	let received!: () => void;
	const ready = new Promise<void>(resolve => { received = resolve; });
	const test = fixture(async action => {
		actions.push(action);
		received();
		if (action.type === 'consent') await pending;
		return { meetings: [meetingInfo], segments: [], hasMore: false };
	});
	try {
		await ready;
		await settled();
		assert.deepEqual(actions, [{ type: 'read', meetingId: null, after: 0 }]);
		assert.match(test.view.element.textContent!, /No audio is saved/);
		button(test.view, 'Agree').click();
		assert.deepEqual(actions[1], { type: 'consent', meetingId: 'first', accept: true });
		test.disconnected();
		release();
		await settled();
		assert.equal(test.view.element.querySelector('.ash-meeting')?.textContent, '');
	} finally { test.dispose(); }
});

test('Meeting history reads without a call and renders overlapping speakers in time order as plain text', async () => {
	const test = fixture();
	const history = new MeetingHistory(test.browser.window.document, {
		...test.calls, start: async () => assert.fail('History must not join a call'),
		meetingHistory: async query => ({
			meetings: [{ ...meetingInfo, canRead: true, state: 'ended' }], hasMore: false,
			segments: query.meetingId ? [
				{ sequence: 1, memberId: 'b', speaker: 'Bo', startMs: 2400, endMs: 3600, text: '<b>second</b>' },
				{ sequence: 2, memberId: 'a', speaker: 'Alex', startMs: 1200, endMs: 2800, text: 'first' },
			] : [],
		}),
	});
	try {
		const ref = { serverUrl: 'https://example.test', spaceId: 'space', channelId: 'channel' };
		await history.open(ref, 'Team');
		assert.match(history.element.textContent!, /Planning/);
		await history.open(ref, 'Team', 'first');
		assert.deepEqual([...history.element.querySelectorAll('li')].map(item => item.textContent), ['Alex0:01first', 'Bo0:02<b>second</b>']);
		assert.equal(history.element.querySelector('b'), null);
	} finally { history.dispose(); test.dispose(); }
});

test('Meeting host explicitly confirms before starting and can stop without ending the call in Chinese', async () => {
	const messages = chineseCatalog.bundles.ash;
	setNlsMessages('zh-CN', chineseCatalog.bundles);
	const actions: string[] = [];
	let received!: () => void;
	const ready = new Promise<void>(resolve => { received = resolve; });
	const test = fixture(async action => {
		actions.push(action.type);
		received();
		if (action.type === 'start') assert.equal(action.title, 'Roadmap');
		return {
			permissions: { revision: 0, transcription: true, minutes: true, questions: true, sharing: true },
			meetings: action.type === 'start' ? [{ ...meetingInfo, title: action.title, canManage: true, confirmed: true, canRead: true }] : [],
			hasMore: false, segments: [],
		};
	});
	try {
		await ready;
		await settled();
		assert.equal(test.view.element.querySelector('details > summary')?.textContent, '房间设置');
		assert.equal(test.view.element.querySelector('.meeting-permissions h3')?.textContent, '会议权限');
		assert.equal(test.view.element.querySelectorAll('.meeting-permission-fields [role="switch"]:checked').length, 4);
		button(test.view, messages['meeting.start']).click();
		assert.ok(test.view.element.textContent?.includes(messages['meeting.notice']));
		assert.deepEqual(actions, ['read']);
		const title = test.view.element.querySelector<HTMLInputElement>('.ash-meeting input')!;
		title.value = 'Roadmap';
		title.dispatchEvent(new test.browser.window.Event('input'));
		button(test.view, messages['meeting.confirm']).click();
		await settled();
		button(test.view, messages['meeting.stop']).click();
		await settled();
		assert.deepEqual(actions, ['read', 'start', 'stop']);
		assert.equal(test.calls.state?.connection, 'connected');
		assert.equal(button(test.view, messages['meeting.start']).disabled, false);
	} finally { test.dispose(); resetNlsResolver(); }
});

test('Only the room owner can change meeting permissions and a stale save reloads the authoritative switches', async () => {
	const changes: unknown[] = [];
	let read!: () => void;
	const ready = new Promise<void>(resolve => { read = resolve; });
	let refresh!: () => void;
	const refreshed = new Promise<void>(resolve => { refresh = resolve; });
	let permissions = { revision: 2, transcription: false, minutes: true, questions: true, sharing: true };
	const test = fixture(async action => {
		if (action.type === 'setPermission') {
			changes.push(action);
			if (changes.length === 1) {
				permissions = { ...permissions, revision: 3, questions: false };
				throw new Error('Conflict');
			}
			permissions = { ...permissions, revision: 4, [action.permission]: action.enabled };
		} else if (changes.length) refresh();
		else read();
		return {
			permissions, segments: [], hasMore: false,
			meetings: [{ ...meetingInfo, confirmed: true, canRead: true, canManage: true, state: 'paused' }],
		};
	});
	try {
		await ready;
		await settled();
		const settings = test.view.element.querySelector('details')!;
		settings.open = true;
		const fields = settings.querySelectorAll<HTMLInputElement>('[role=switch]');
		assert.equal(fields.length, 4);
		assert.equal(fields[0].checked, false);
		assert.doesNotMatch(test.view.element.textContent!, /Resume/);
		fields[1].click();
		await refreshed;
		await settled();
		assert.equal(fields[1].checked, true);
		assert.equal(fields[2].checked, false);
		assert.match(settings.textContent!, /Could not save/);
		fields[1].click();
		await settled();
		assert.equal(fields[1].checked, false);
		assert.deepEqual(changes, [2, 3].map(expectedRevision => ({ type: 'setPermission', permission: 'minutes', enabled: false, expectedRevision })));
		test.setOwner(false);
		assert.ok(settings.hidden && !settings.open);
		assert.ok(fields[0].disabled);
		assert.equal(button(test.view, 'Stop transcription').disabled, false);
	} finally { test.dispose(); }
});
