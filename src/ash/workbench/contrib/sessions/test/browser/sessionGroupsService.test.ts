import { testSessionLookup } from './testSessionLookup.js';
import { createSession } from '../../common/sessionModel.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import type { ISessionsManagementService } from '../../common/sessionsManagement.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../../services/storage/browser/storageService.js';
import { SessionSectionOrderService } from '../../../../services/sessions/browser/sessionSectionOrderService.js';
import { getSessionGroupSectionId, type SessionGroupTree, SessionGroupsService } from '../../browser/sessionGroupsService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

ensureNoDisposablesAreLeakedInTestSuite();
test('session groups persist moves, validate complete ordering and retain tasks after deletion', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	try {
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'groups', flushInterval: 0 });
		using groups = new SessionGroupsService(storage, { ...testSessionLookup, sessions: [], onDidChange: Event.None } as unknown as ISessionsManagementService);
		const first = await groups.createGroup('Review');
		const second = await groups.createGroup('Release');
		await groups.move('session-1', first.sectionId);
		await groups.move('session-2', first.sectionId);
		await assert.rejects(groups.reorder(first.sectionId, ['session-1', 'session-1']));
		await assert.rejects(groups.reorder(first.sectionId, ['session-1']));
		await groups.reorder(first.sectionId, ['session-2', 'session-1']);
		await groups.move('session-1', second.sectionId);
		await groups.setGroupAppearance(second.sectionId, { icon: 'chat', color: 'charts.blue' });
		assert.deepEqual(groups.getGroups().map(group => group.sessionIds), [['session-2'], ['session-1']]);
		using restored = new SessionGroupsService(storage, { ...testSessionLookup, sessions: [], onDidChange: Event.None } as unknown as ISessionsManagementService);
		assert.deepEqual(restored.getGroups(), groups.getGroups());
		assert.equal(restored.getGroups()[1].icon, 'chat');
		assert.equal(restored.getGroups()[1].color, 'charts.blue');
		await restored.renameGroup(second.sectionId, 'Ship');
		assert.equal(groups.getGroups()[1].name, 'Ship');
		await restored.setGroupAppearance(second.sectionId, { color: undefined });
		assert.equal(groups.getGroups()[1].color, undefined);
		assert.equal(groups.getGroups()[1].icon, 'chat');
		let appearanceChanges = 0;
		{
			using listener = groups.onDidChange(() => appearanceChanges++);
			await restored.setGroupAppearance(second.sectionId, { color: undefined });
			await restored.setGroupAppearance('missing', { icon: 'chat' });
		}
		assert.equal(appearanceChanges, 0);
		const undo = await restored.deleteGroup(first.sectionId);
		assert.equal(groups.getGroups().length, 1);
		await restored.move('session-1', null);
		assert.deepEqual(groups.getGroups()[0].sessionIds, []);
		await restored.move('session-2', second.sectionId);
		await undo();
		assert.deepEqual(groups.getGroups().map(group => [group.sectionId, group.sessionIds]), [[first.sectionId, []], [second.sectionId, ['session-2']]]);
		await assert.rejects(groups.move('session-1', 'unknown'));
		await assert.rejects(groups.createGroup(' '));
	} finally { dom.window.close(); }
});

test('cancelled group writes leave saved state unchanged', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	try {
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'cancelled-groups', flushInterval: 0 });
		using groups = new SessionGroupsService(storage, { ...testSessionLookup, sessions: [], onDidChange: Event.None } as unknown as ISessionsManagementService);
		const abort = new AbortController();
		const created = groups.createGroup('Cancelled', abort.signal);
		abort.abort();
		await assert.rejects(created);
		assert.deepEqual(groups.getGroups(), []);
		using restored = new SessionGroupsService(storage, { ...testSessionLookup, sessions: [], onDidChange: Event.None } as unknown as ISessionsManagementService);
		assert.deepEqual(restored.getGroups(), []);
	} finally { dom.window.close(); }
});

test('archiving removes group membership and restoring permits reassignment', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	try {
		using changed = new Emitter<void>();
		let sessions = [createSession({ sessionId: 'session-1', title: 'First', status: 'active', nextApprovalMode: 'manual', chats: [] })];
		const management = {
			getSession: (id: string) => sessions.find(session => session.sessionId === id),
			get sessions() { throw new Error('Group changes must not enumerate the catalog'); },
			onDidChange: changed.event,
		} as unknown as ISessionsManagementService;
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'archived-groups', flushInterval: 0 });
		using groups = new SessionGroupsService(storage, management);
		const group = await groups.createGroup('Review');
		await groups.move('session-1', group.sectionId);
		await groups.move('not-yet-loaded', group.sectionId);
		changed.fire();
		await groups.renameGroup(group.sectionId, 'In progress');
		assert.deepEqual(groups.getGroups()[0].sessionIds, ['session-1', 'not-yet-loaded']);
		await groups.move('not-yet-loaded', null);
		sessions = [createSession({ sessionId: 'session-1', title: 'First', status: 'archived', nextApprovalMode: 'manual', chats: [] })];
		changed.fire();
		await groups.renameGroup(group.sectionId, 'Review later');
		assert.deepEqual(groups.getGroups()[0].sessionIds, []);
		await assert.rejects(groups.move('session-1', group.sectionId));
		sessions = [createSession({ sessionId: 'session-1', title: 'First', status: 'active', nextApprovalMode: 'manual', chats: [] })];
		changed.fire();
		await groups.move('session-1', group.sectionId);
		assert.deepEqual(groups.getGroups()[0].sessionIds, ['session-1']);
	} finally { dom.window.close(); }
});

test('restored group membership removes already archived Sessions before later edits', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	try {
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'restored-archived', flushInterval: 0 });
		using original = new SessionGroupsService(storage, { ...testSessionLookup, sessions: [], onDidChange: Event.None } as unknown as ISessionsManagementService);
		const group = await original.createGroup('Review');
		await original.move('archived', group.sectionId);
		await original.move('active', group.sectionId);
		const management = { ...testSessionLookup, sessions: (['archived', 'active'] as const).map(status => createSession({ sessionId: status, title: status, status, chats: [], nextApprovalMode: 'manual' })), onDidChange: Event.None } as unknown as ISessionsManagementService;
		using restored = new SessionGroupsService(storage, management);
		await restored.renameGroup(group.sectionId, 'After restart');
		assert.deepEqual(restored.getGroups(), [{ sectionId: group.sectionId, createdAt: group.createdAt, name: 'After restart', sessionIds: ['active'] }]);
	} finally { dom.window.close(); }
});

test('moving an existing member to the same group retains the saved order', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	try {
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'same-group', flushInterval: 0 });
		using groups = new SessionGroupsService(storage, { ...testSessionLookup, sessions: [], onDidChange: Event.None } as unknown as ISessionsManagementService);
		const group = await groups.createGroup('Review');
		await groups.move('first', group.sectionId);
		await groups.move('second', group.sectionId);
		await groups.move('first', group.sectionId);
		assert.deepEqual(groups.getGroups()[0].sessionIds, ['first', 'second']);
	} finally { dom.window.close(); }
});

test('session group tree orders siblings, moves subtrees, prevents cycles and restores nested membership', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	try {
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'group-tree', flushInterval: 0 });
		const management = { ...testSessionLookup, sessions: [], onDidChange: Event.None } as unknown as ISessionsManagementService;
		using groups = new SessionGroupsService(storage, management);
		const order = new SessionSectionOrderService(storage);
		const root = await groups.createGroup('Root');
		const other = await groups.createGroup('Other');
		const first = await groups.createGroup('First', undefined, undefined, root.sectionId);
		const second = await groups.createGroup('Second', undefined, undefined, root.sectionId);
		await groups.move('one', { newGroup: 'Leaf', parentId: first.sectionId });
		const tree = (mode = 'chat') => groups.getTree(mode);
		const leaf = tree().getDestinations('one').current!;
		const names = (snapshot: SessionGroupTree) => snapshot.getDestinations().available.map(group => group.name);
		assert.deepEqual(names(tree()), ['Other', 'Root', 'Second', 'First', 'Leaf']);
		assert.equal(tree().getLabel(leaf), 'Root › First › Leaf');
		const ids = [other, root].map(group => getSessionGroupSectionId(group.sectionId));
		order.reorder('chat', ids, ids[1]!, ids[0]!);
		await groups.moveGroup(first.sectionId, root.sectionId, { siblingId: second.sectionId, position: 'before' });
		assert.deepEqual(names(tree()), ['Root', 'First', 'Leaf', 'Second', 'Other']);
		assert.deepEqual(names(tree('code')), ['Other', 'Root', 'First', 'Leaf', 'Second']);
		await groups.moveGroup(root.sectionId, leaf);
		await groups.moveGroup(leaf, leaf);
		await groups.moveGroup(first.sectionId, 'missing');
		assert.equal(tree().getLabel(leaf), 'Root › First › Leaf');
		const comparison = await groups.createGroup('Compare', undefined, 'comparison');
		await groups.moveGroup(leaf, comparison.sectionId);
		await assert.rejects(groups.move('one', { newGroup: 'Invalid', parentId: comparison.sectionId }));
		assert.equal(tree().getLabel(leaf), 'Root › First › Leaf');
		using restored = new SessionGroupsService(storage, management);
		assert.deepEqual(names(restored.getTree('chat')), names(tree()));
		await restored.move('two', second.sectionId);
		const undo = await restored.deleteGroup(root.sectionId);
		assert.deepEqual(names(tree()), ['Other']);
		await groups.move('two', other.sectionId);
		await undo();
		assert.equal(tree().getDestinations('two').current, other.sectionId);
		assert.equal(tree().getDestinations('one').current, leaf);
		assert.deepEqual(names(tree()), ['Root', 'First', 'Leaf', 'Second', 'Other']);
		await groups.moveGroup(first.sectionId, other.sectionId);
		assert.equal(tree().getLabel(leaf), 'Other › First › Leaf');
		await groups.moveGroup(first.sectionId, undefined);
		assert.equal(tree().getLabel(leaf), 'First › Leaf');
	} finally { dom.window.close(); }
});

test('legacy group IDs and membership survive missing and cyclic parent links', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	try {
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'legacy-groups', flushInterval: 0 });
		storage.store('sessions.groups', JSON.stringify([
			{ sectionId: 'legacy', name: 'Legacy', sessionIds: ['one'] },
			{ sectionId: 'orphan', name: 'Orphan', parentId: 'missing', sessionIds: ['two'] },
			{ sectionId: 'cycle', name: 'Cycle', parentId: 'cycle', sessionIds: ['three'] },
		]), StorageScope.PROFILE, StorageTarget.USER);
		const management = { ...testSessionLookup, sessions: [], onDidChange: Event.None } as unknown as ISessionsManagementService;
		using groups = new SessionGroupsService(storage, management);
		assert.deepEqual(groups.getTree('chat').getSubgroups().map(group => group.sectionId), ['legacy', 'orphan', 'cycle']);
		await groups.moveGroup('orphan', 'legacy');
		using restored = new SessionGroupsService(storage, management);
		const tree = restored.getTree('chat');
		assert.equal(tree.getLabel('orphan'), 'Legacy › Orphan');
		assert.equal(tree.getDestinations('two').current, 'orphan');
		assert.equal(tree.getDestinations('three').current, 'cycle');
	} finally { dom.window.close(); }
});
