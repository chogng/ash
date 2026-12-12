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
import { PluginToolPermissions } from '../../browser/agentPluginEditor/pluginToolPermissions.js';

function snapshot(revision: number, permission: PluginToolPermission, canChangeEnablement = true): ExtensionsBuiltInProviders {
	return {
		revision, canChangeEnablement,
		providers: [{ id: 'ash.github', enabled: true, running: true, tools: [{ name: 'github_pr_read', readOnly: true, permission }] }],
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
	const view = new PluginToolPermissions(parent, 'ash.github', initial, plugin,
		extensions as IExtensionManagementService, {} as IContextMenuService, getHoverDelegate() as IHoverService,
		{ error: (message: string) => errors.push(message) } as Partial<INotificationService> as INotificationService);
	const buttons = parent.querySelectorAll<HTMLButtonElement>('.ash-segmented-control-option');
	return { parent, view, buttons, errors, [Symbol.dispose]() { view.dispose(); window.close(); } };
}

test('read-only connections show the actual tool permission without allowing individual or batch changes', () => {
	using page = render(snapshot(1, 'deny', false), {});
	assert.equal(page.buttons.length, 3);
	assert.ok([...page.buttons].every(button => button.disabled));
	assert.equal(page.buttons[2]!.getAttribute('aria-pressed'), 'true');
	assert.ok(page.parent.querySelector('.plugin-tool-batch:disabled'));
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
	assert.deepEqual(writes, [['ash.github', ['github_pr_read'], 'allow', 1]]);
	assert.equal(page.errors.length, 1);
	assert.equal(page.parent.ownerDocument.activeElement, allow);
	assert.equal(page.buttons[2]!.getAttribute('aria-pressed'), 'true');
	current = snapshot(1, 'allow');
	await page.view.refresh();
	assert.equal(page.buttons[2]!.getAttribute('aria-pressed'), 'true');
	current = snapshot(3, 'deny', false);
	assert.equal(await page.view.refresh(), false);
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
	page.parent.querySelector<HTMLElement>('.plugin-tool-name')!.click();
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
