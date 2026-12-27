import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { getHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { promiseWithResolvers } from '../../../../../base/common/async.js';
import type { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import type { ExtensionsBuiltInProviders, IExtensionManagementService, PluginToolDetails, PluginToolPermission } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { IHoverService } from '../../../../../platform/hover/browser/hoverService.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { BuiltInProviderModel } from '../../browser/agentPluginEditor/agentPluginItems.js';
import { PluginToolPermissions } from '../../browser/agentPluginEditor/pluginToolPermissions.js';

function snapshot(revision: number, permission: PluginToolPermission, canChangeEnablement = true): ExtensionsBuiltInProviders {
	return {
		revision, canChangeEnablement,
		providers: [{ id: 'ash.github', enabled: true, running: true, tools: [{ name: 'github_pr_read', definitionDigest: 'a'.repeat(64), description: '', readOnly: true, permission }] }],
	};
}

function render(initial: ExtensionsBuiltInProviders, extensions: Partial<IExtensionManagementService>, localized = true) {
	const { window } = new JSDOM();
	const parent = window.document.body;
	const errors: string[] = [];
	const plugin = {
		tools: new Map(localized ? [['github_pr_read', { label: 'Read PR', description: 'Localized description' }]] : []),
		inputDescriptions: new Map([['repository', 'Repository name']]),
	};
	const backend = new BuiltInProviderModel(initial.providers[0]!, initial);
	let reloads = 0;
	const view = new PluginToolPermissions(parent, backend, plugin, { refresh: async () => { reloads++; }, isCurrent: () => true },
		extensions as IExtensionManagementService, {} as IContextMenuService, getHoverDelegate() as IHoverService,
		{ error: (message: string) => errors.push(message) } as Partial<INotificationService> as INotificationService);
	const buttons = parent.querySelectorAll<HTMLButtonElement>('.ash-segmented-control-option');
	return { parent, buttons, errors, backend, get reloads() { return reloads; }, [Symbol.dispose]() { view.dispose(); window.close(); } };
}

test('read-only connections show the actual tool permission without allowing individual or batch changes', () => {
	using page = render(snapshot(1, 'deny', false), {});
	assert.equal(page.buttons.length, 3);
	assert.ok([...page.buttons].every(button => button.disabled));
	assert.equal(page.buttons[2]!.getAttribute('aria-pressed'), 'true');
	assert.ok(page.parent.querySelector('.plugin-tool-batch:disabled'));
});

test('permission edits use the latest provider revision after an enablement change', async () => {
	const revisions: number[] = [];
	using page = render(snapshot(1, 'ask'), {
		async setToolPermission(_id, _tools, permission, revision) {
			revisions.push(revision);
			return snapshot(3, permission);
		},
	});
	const updated = snapshot(2, 'deny');
	page.backend.update({ ...updated, providers: [{ ...updated.providers[0]!, enabled: false }] });
	assert.equal(page.buttons[2]!.getAttribute('aria-pressed'), 'true');
	page.buttons[0]!.click();
	await setImmediate();
	assert.deepEqual(revisions, [2]);
	assert.equal(page.backend.revision, 3);
	page.backend.update(updated);
	assert.equal(page.buttons[0]!.getAttribute('aria-pressed'), 'true');
});

test('a rejected tool permission edit reloads the server selection and preserves keyboard focus', async () => {
	const writes: unknown[] = [];
	let current = snapshot(2, 'deny');
	using page = render(snapshot(1, 'ask'), {
		async setToolPermission(...args) { writes.push(args); throw new Error('revision changed'); },
		async listBuiltInProviders() { return current; },
	});
	const allow = page.buttons[0]!;
	allow.focus();
	allow.click();
	assert.equal(page.buttons[1]!.getAttribute('aria-pressed'), 'true');
	await setImmediate();
	assert.deepEqual(writes, [['ash.github', snapshot(1, 'ask').providers[0]!.tools, 'allow', 1]]);
	assert.equal(page.errors.length, 1);
	assert.equal(page.parent.ownerDocument.activeElement, allow);
	assert.equal(page.buttons[2]!.getAttribute('aria-pressed'), 'true');
	page.backend.update(snapshot(1, 'allow'));
	assert.equal(page.buttons[2]!.getAttribute('aria-pressed'), 'true');
	current = snapshot(3, 'deny', false);
	allow.click();
	await setImmediate();
	assert.equal(page.reloads, 1);
	assert.equal(page.backend.revision, 2);
});

test('a failed permission edit followed by a failed catalog read re-resolves the permission panel', async () => {
	using page = render(snapshot(1, 'ask'), {
		async setToolPermission() { throw new Error('revision changed'); },
		async listBuiltInProviders() { throw new Error('offline'); },
	});
	page.buttons[0]!.click();
	await setImmediate();
	assert.equal(page.reloads, 1);
	assert.equal(page.errors.length, 1);
	assert.equal(page.buttons[1]!.getAttribute('aria-pressed'), 'true');
});

test('row disclosure shares a pending read, preserves localized text and keeps schema and permission controls independent', async () => {
	const pending = promiseWithResolvers<PluginToolDetails>();
	const requests: unknown[] = [];
	using page = render(snapshot(1, 'ask'), {
		getToolDetails(...args) { requests.push(args); return pending.promise; },
		async setToolPermission() { return snapshot(2, 'allow'); },
	});
	const toggle = page.parent.querySelector<HTMLButtonElement>('.plugin-tool-row > [aria-controls]')!;
	const fields = page.parent.querySelector<HTMLElement>('.plugin-tool-fields')!;
	const description = page.parent.querySelector<HTMLElement>('.plugin-tool-description')!;
	assert.equal(toggle.getAttribute('aria-controls'), fields.id);
	assert.ok(fields.hidden);
	assert.equal(requests.length, 0);
	const name = page.parent.querySelector<HTMLElement>('.plugin-tool-name')!;
	assert.equal(name.hasAttribute('title'), false);
	name.click();
	assert.equal(toggle.getAttribute('aria-expanded'), 'true');
	assert.ok(fields.querySelector('[role=status]'));
	toggle.click();
	description.click();
	toggle.click();
	pending.resolve({
		description: 'Full <b>description</b>',
		inputs: [{ name: 'repository', types: ['string', 'null'], required: true, description: 'Name' }],
		inputSchema: { type: 'object', description: '<b>literal</b>' },
	});
	await setImmediate();
	assert.ok(fields.hidden);
	assert.equal(description.textContent, 'Localized description');
	description.click();
	assert.equal(description.textContent, 'Localized description');
	assert.equal(fields.querySelector('.plugin-tool-inputs span:last-child')!.textContent, 'Repository name');
	assert.equal(fields.querySelector('code')!.textContent, 'github_pr_read');
	assert.equal(fields.querySelector('em')!.textContent, 'string | null');
	assert.equal(fields.querySelector('.plugin-tool-inputs span')!.textContent, 'required');
	fields.querySelector('summary')!.click();
	assert.ok(fields.querySelector('details')!.open);
	assert.match(fields.querySelector('pre')!.textContent, /<b>literal<\/b>/);
	assert.equal(page.parent.querySelector('b'), null);
	page.buttons[0]!.click();
	await setImmediate();
	assert.equal(page.buttons[0]!.getAttribute('aria-pressed'), 'true');
	assert.equal(fields.hidden, false);
	toggle.click();
	assert.equal(description.textContent, 'Localized description');
	assert.deepEqual(requests, [['ash.github', 'github_pr_read']]);
});

test('a disabled tool on a read-only connection can retry a failed details read', async () => {
	let attempts = 0;
	using page = render(snapshot(1, 'deny', false), {
		async getToolDetails() {
			if (++attempts === 1) { throw new Error('disconnected'); }
			return { description: 'Full', inputs: [], inputSchema: { type: 'object' } };
		},
	}, false);
	const toggle = page.parent.querySelector<HTMLButtonElement>('.plugin-tool-row > [aria-controls]')!;
	toggle.click();
	await setImmediate();
	assert.match(page.parent.querySelector('[role=status]')!.textContent, /retry/);
	toggle.click();
	toggle.click();
	await setImmediate();
	assert.equal(page.parent.querySelector('.plugin-tool-description')!.textContent, 'Full');
	assert.equal(page.parent.querySelector('.plugin-tool-inputs')!.textContent, 'No inputs');
	assert.equal(page.parent.querySelector('[role=status]'), null);
});

test('connected and native tools share permission groups, decisions and expandable input details', async () => {
	const base = snapshot(1, 'ask');
	const native = base.providers[0]!;
	const connected = {
		name: 'remote_search', title: 'Search issues', description: 'Find matching issues.',
		readOnly: true, permission: 'ask' as const, definitionDigest: 'b'.repeat(64),
	};
	const tools = [...native.tools!, connected, { ...connected, name: 'remote_edit', title: 'Edit issue', readOnly: false }];
	const combined = { ...base, providers: [{ ...native, tools }] };
	using page = render(combined, {
		async getToolDetails(id, name) {
			assert.deepEqual([id, name], ['ash.github', connected.name]);
			return {
				description: connected.description,
				inputs: [{ name: 'repository', required: true, types: ['string'], description: 'Full repository path' }],
				inputSchema: { type: 'object', required: ['repository'] },
			};
		},
		async setToolPermission(id, selection, permission, expectedRevision) {
			assert.deepEqual([id, selection, permission, expectedRevision], ['ash.github', [connected], 'deny', 1]);
			return { ...combined, revision: 2, providers: [{ ...native, tools: tools.map(tool => tool === connected ? { ...tool, permission } : tool) }] };
		},
	});
	const groups = page.parent.querySelectorAll('.plugin-tool-group');
	assert.equal(groups.length, 2);
	assert.deepEqual([...groups[1]!.querySelectorAll('.plugin-tool-name')].map(node => node.textContent), ['Read PR', 'Search issues']);
	const row = groups[1]!.querySelectorAll('.plugin-tool-row')[1]!;
	assert.equal(row.querySelector('.plugin-tool-description')!.textContent, connected.description);
	row.querySelector<HTMLButtonElement>('[aria-controls]')!.click();
	await setImmediate();
	assert.deepEqual([...row.querySelectorAll('dt')].map(node => node.textContent), ['Tool name', 'Inputs', 'Schema']);
	assert.equal(row.querySelector('code')!.textContent, connected.name);
	assert.match(row.querySelector('.plugin-tool-inputs')!.textContent, /Full repository path/);
	assert.match(row.querySelector('pre')!.textContent, /repository/);
	const deny = row.querySelectorAll<HTMLButtonElement>('.ash-segmented-control-option')[2]!;
	deny.click();
	await setImmediate();
	assert.equal(deny.getAttribute('aria-pressed'), 'true');
	assert.equal(page.errors.length, 0);
	const changed = { ...combined, revision: 2, providers: [{ ...native, tools: tools.map(tool => ({ ...tool, definitionDigest: 'c'.repeat(64) })) }] };
	assert.equal(page.backend.update(changed), false);
});
