import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { BrowserContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ILearningService, type LearningAction, type LearningPage, type LearningSpace, type LearningView } from '../../../../../platform/learning/common/learningService.js';
import { IChatSessionNavigationService } from '../../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { librarySectionRegistry, type ILibrarySectionHost, type LibraryLayout } from '../../../library/browser/library.js';
import { LearningWidget } from '../../browser/learningWidget.js';
import { draftChoices } from '../../browser/learningSources.js';
import { URI } from '../../../../../base/common/uri.js';
import '../../browser/learning.contribution.js';

const page: LearningPage = {
	summary: { id: 'guide', title: 'Release guide', kind: 'page', status: 'current', owner: 'user', revision: 3, collection: 'Guides', updatedAt: 123, pending: true },
	content: { origin: null, body: 'Retain this text.', reason: '', links: [], description: '', evaluation: null, sources: [] },
	suggestion: { origin: null, body: 'Suggested <img src="https://example.invalid/image">', reason: 'A correction', links: [], description: '', evaluation: null, sources: [{ session: 's', thread: 't', turn: 'x', item: 'y' }] },
	impact: { exposures: 5, citations: 2, applied: 3, helpful: 1, harmful: 1, corrections: 1 },
	history: [], sharedWith: [], vote: null,
};

function fixture(resources: DisposableStore, selected = page) {
	const { window } = new JSDOM();
	resources.add(toDisposable(() => window.close()));
	const { document } = window;
	const services = resources.add(new InstantiationService());
	services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(document.body)));
	const unexpected = async (): Promise<never> => { throw new Error('Unexpected dialog'); };
	services.registerInstance(IDialogService, {
		_serviceBrand: undefined,
		onDidShowDialog: Event.None, onWillShowDialog: Event.None, info: unexpected, warn: unexpected, error: unexpected,
		confirm: async () => ({ confirmed: true }), prompt: unexpected, input: unexpected, about: unexpected,
	});
	const opened: string[] = [];
	services.registerInstance(IChatSessionNavigationService, {
		_serviceBrand: undefined,
		createNewConversation: () => false, revision: 0, getActiveConversation: () => undefined, getConversations: () => [],
		captureActiveDraft: async () => undefined, openConversation: async (session, thread) => { opened.push(session, thread); },
		startVoiceConversation: async () => undefined, appendToActiveDraft: () => undefined,
	});
	const writes: { space: LearningSpace; revision: number; action: LearningAction; }[] = [];
	const reads: LearningSpace[] = [];
	const change = resources.add(new Emitter<void>());
	const contribution = librarySectionRegistry.all.find(item => item.id === 'knowledge')!;
	assert.equal(contribution.isAvailable?.(services), false);
	services.registerInstance(ILearningService, {
		_serviceBrand: undefined,
		onDidChange: change.event,
		async read(space, query): Promise<LearningView> {
			reads.push(space);
			const historic = { ...selected.summary, pending: false, revision: 2 };
			const detail = { ...selected, history: [selected.summary, historic], ...(query?.revision === 2 ? { summary: historic, suggestion: null } : {}) };
			return {
				connected: [], projects: [{ id: 'p', name: 'Launch', mode: 'chat' }], policyRevision: 5, policy: { organize: false, recall: false, maintainMemory: false, suggestSkills: false, dailyCalls: 12, idleMinutes: 30 },
				pages: [selected.summary], total: 1, page: query?.page ? detail : null,
				activity: [], metrics: { completed: 2, retrieved: 5, exposures: 4, applied: 1, citations: 1, corrections: 1, helpful: 0, harmful: 1, unknown: 3, up: 0, down: 1 },
				memoryReady: null, queued: 0, running: false, callsToday: 0,
			};
		},
		async write(space, revision, action) {
			writes.push({ space, revision, action });
			return { page: 'id' in action ? action.id : null, revision: revision + 1 };
		},
		async feedback() { },
	});
	const node = () => document.body.appendChild(document.createElement('div'));
	let state: object | undefined;
	const host: ILibrarySectionHost = {
		getViewState<T extends object>(initial: T): T { return (state ??= initial) as T; },
		getShared() { throw new Error('Unexpected shared widget'); },
		createItems(layout) {
			assert.equal(layout, 'list');
			return document.createElement('div');
		},
		layout: observableValue<LibraryLayout>('layout', 'list'),
		scope: document.body, panelId: 'learning', viewport: document.body, search: node(), actions: node(), content: node(),
	};
	assert.equal(contribution.isAvailable?.(services), true);
	let widget = resources.add(contribution.create(services, host));
	const remount = () => {
		widget.setVisible(false);
		widget.dispose();
		for (const element of [host.search, host.actions, host.content]) element.replaceChildren();
		widget = resources.add(contribution.create(services, host));
		widget.setVisible(true);
	};
	widget.setVisible(true);
	const button = (label: string) => {
		const match = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label || b.getAttribute('aria-label') === label);
		assert.ok(match, 'Missing ' + label + ' in ' + document.body.textContent);
		return match;
	};
	const tick = () => new Promise<void>(resolve => setImmediate(resolve));
	return { button, document, window, change, writes, reads, widget, remount, tick, opened };
}

test('Knowledge reviews preserve protected content, use the visible revision and navigate the exact source', async () => {
	using resources = new DisposableStore();
	const f = fixture(resources);
	await f.tick();
	f.button('Release guide').click();
	await f.tick();
	assert.match(f.document.body.textContent!, /Retain this text/);
	assert.match(f.document.body.textContent!, /5 loaded · 2 cited · 3 applied/);
	assert.match(f.document.body.textContent!, /Helpful 1 · Harmful 1 · Corrections 1 · Unknown 3/);
	assert.match(f.document.body.textContent!, /Suggested <img/);
	assert.equal(f.document.querySelector('img'), null);
	f.button('Conversation 1').click();
	assert.deepEqual(f.opened, ['s', 't']);
	f.button('Approve page').click();
	await f.tick();
	assert.deepEqual(f.writes, [{ space: { mode: 'chat', project: null }, revision: 3, action: { type: 'accept', id: 'guide', pending: true } }]);
});

test('Changing learning settings targets only the selected scope and uses the observed policy revision', async () => {
	using resources = new DisposableStore();
	const f = fixture(resources);
	await f.tick();
	f.button('Learning settings').click();
	const switches = [...f.document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
	assert.equal(switches.length, 4);
	assert.ok(switches[2].disabled, 'Personal Chat cannot update model memories');
	switches[1].click();
	await f.tick();
	assert.equal(f.writes[0].revision, 5);
	assert.deepEqual(f.writes[0].space, { mode: 'chat', project: null });
	assert.equal(f.writes[0].action.type, 'configure');
	if (f.writes[0].action.type === 'configure') assert.ok(f.writes[0].action.policy.organize);
});

test('A background event and tab switch do not overwrite an unsaved page', async () => {
	using resources = new DisposableStore();
	const f = fixture(resources);
	await f.tick();
	f.button('New page').click();
	const title = f.document.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
	const body = f.document.querySelector('textarea')!;
	assert.ok(f.button('Save page').disabled);
	title.value = 'Positioning';
	body.value = 'Independent makers';
	for (const input of [title, body]) input.dispatchEvent(new f.window.Event('input', { bubbles: true }));
	f.change.fire();
	f.widget.setVisible(false);
	f.widget.setVisible(true);
	assert.equal(f.document.querySelector('textarea')?.value, 'Independent makers');
	f.remount();
	assert.equal(f.document.querySelector('textarea')?.value, 'Independent makers');
	f.button('Save page').click();
	await f.tick();
	assert.deepEqual(f.writes[0].action, { type: 'save', origin: null, id: null, title: 'Positioning', collection: '', body: 'Independent makers', links: [] });
});

test('Opening project knowledge targets the correct Chat scope and preserves an unsaved draft', async () => {
	using resources = new DisposableStore();
	const f = fixture(resources);
	await f.tick();
	const widget = f.widget;
	assert.ok(widget instanceof LearningWidget);
	await widget.openSpace({ mode: 'chat', project: 'p' });
	assert.deepEqual(f.reads.at(-1), { mode: 'chat', project: 'p' });
	f.button('New page').click();
	const body = f.document.querySelector('textarea')!;
	body.value = 'Still editing';
	body.dispatchEvent(new f.window.Event('input', { bubbles: true }));
	await widget.openSpace({ mode: 'code', project: null });
	assert.equal(f.document.querySelector('textarea')?.value, 'Still editing');
	assert.equal(f.reads.at(-1)?.project, 'p');
	assert.match(f.document.body.textContent!, /Save or cancel/);
});

test('Knowledge copies offer only text sources and keep their original identity', () => {
	const choices = draftChoices([
		{ kind: 'folder', name: 'Private', resource: URI.file('/private') },
		{ kind: 'text', id: 'copy', name: 'Positioning', content: 'For designers' },
	], [
		{ kind: 'text', text: 'Concise', title: 'Voice', id: 'voice', pinned: false, addedAt: 5 },
		{ kind: 'file', fileName: 'Notes', title: 'Notes', id: 'file', blob: new Blob(), pinned: false, addedAt: 6 },
	]);
	assert.deepEqual(choices.map(choice => choice.origin), [
		{ kind: 'projectText', id: 'copy', title: 'Positioning' },
		{ kind: 'asset', id: 'voice', title: 'Voice' },
		null,
	]);
	assert.equal(choices[2].collection, 'Brand');
	assert.match(choices[2].body, /Audience and positioning/);
});

test('Clearing history uses the selected scope and policy revision', async () => {
	using resources = new DisposableStore();
	const f = fixture(resources);
	await f.tick();
	f.button('Learning settings').click();
	f.button('Clear learning history').click();
	await f.tick();
	assert.deepEqual(f.writes, [{ space: { mode: 'chat', project: null }, revision: 5, action: { type: 'clearHistory' } }]);
});

test('A failed Skill cannot be approved, while a passing candidate requires an explicit click', async () => {
	for (const passed of [false, true]) {
		using resources = new DisposableStore();
		const f = fixture(resources, {
			...page, summary: { ...page.summary, title: 'release-review', kind: 'skill', status: 'suggested', pending: false },
			content: {
				...page.content, description: 'Review release announcements only.',
				evaluation: {
					model: 'local/test', passed, checks: [{
						request: 'Review the announcement', criterion: 'Verify dates', shouldTrigger: true, triggered: true, previousTriggered: null,
						baseline: false, previous: null, candidate: passed, reason: 'Checked the dates.',
					}]
				},
			},
			suggestion: null,
		});
		await f.tick();
		f.button('release-review').click();
		await f.tick();
		assert.equal(f.writes.length, 0);
		assert.match(f.document.body.textContent!, /Review the announcement/);
		assert.doesNotMatch(f.document.body.textContent!, /Previous ·/);
		const approve = f.button('Approve and enable');
		assert.equal(approve.disabled, !passed);
		approve.click();
		await f.tick();
		assert.equal(f.writes.length, passed ? 1 : 0);
		if (passed) assert.deepEqual(f.writes[0].action, { type: 'accept', id: 'guide', pending: false });
	}
});
