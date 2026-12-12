import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { promiseWithResolvers } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import type { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { TestNotificationService } from '../../../../services/notification/test/common/testNotificationService.js';
import type { IAgentSkill, IPromptsService, SkillManagementSnapshot } from '../../../chat/common/promptSyntax/service/promptsService.js';
import { PluginSkills, type PluginSkillOwner } from '../../browser/agentPluginEditor/pluginSkills.js';
import { ExtensionsInputSource, type ExtensionsCapabilityTarget } from '../../common/extensionsInput.js';

const contextMenus: IContextMenuService = {
	contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None,
	showContextMenu: () => assert.fail('unexpected menu'), hideContextMenu() { },
};

function skill(source: string, sourceKind: IAgentSkill['sourceKind'], name = 'review', packageId?: string): IAgentSkill {
	const owner = packageId ? { id: packageId, loadRelease: async () => assert.fail('listing skills should not load releases') } : undefined;
	return { id: { source, name }, sourceKind, package: owner, name, description: source, contentDigest: 'example', uri: URI.file('/review/SKILL.md'), enabled: false, compatible: true };
}

function snapshot(skills: IAgentSkill[]): SkillManagementSnapshot {
	return { revision: 1, catalog: { generation: 1, skills }, diagnostics: [] };
}

test('plugin skills keep disabled entries, isolate sources and open the exact session skill', async () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	using notifications = new TestNotificationService();
	const panel = window.document.body;
	const cases: [PluginSkillOwner, string, IAgentSkill['sourceKind']][] = [
		[{ source: ExtensionsInputSource.BuiltIn, names: ['review'] }, 'builtin:skill-source:ash-release', 'builtIn'],
		[{ source: ExtensionsInputSource.Local, id: 'example' }, 'plugin-example:skill-source:review', 'plugin'],
		[{ source: ExtensionsInputSource.Registry, id: 'example', names: ['review'] }, 'extension_packages-example:skill-source:review', 'extensions'],
	];
	const catalog = snapshot([
		...cases.map(([owner, source, kind]) => skill(source, kind, 'review', 'id' in owner ? owner.id : undefined)),
		...cases.map(([, source]) => skill(source, 'user')),
		skill('plugin-example2:skill-source:review', 'plugin', 'review', 'example2'),
		skill('builtin:skill-source:ash-release', 'builtIn', 'unrelated'),
		skill('extension_packages-example:skill-source:other', 'extensions', 'other', 'example'),
	]);
	for (const [owner, source] of cases) {
		let opened: ExtensionsCapabilityTarget | undefined;
		const view = new PluginSkills(panel, owner, 'active', async input => { opened = input.target; input.dispose(); }, visible => assert.ok(visible), {
			onDidChangeSkills: Event.None,
			readSkillManagement: async session => { assert.equal(session, 'active'); return catalog; },
		} as Partial<IPromptsService> as IPromptsService, notifications, contextMenus);
		try {
			await view.refresh();
			assert.equal(panel.querySelectorAll('button:not([tabindex="-1"])').length, 1);
			assert.equal(panel.querySelector('.ash-customize-row-metadata')?.textContent, 'Disabled');
			panel.querySelector<HTMLButtonElement>('[role="toolbar"] button')!.click();
			assert.deepEqual(opened, { kind: 'skill', name: 'review', source, sessionId: 'active' });
		} finally {
			view.dispose();
		}
		assert.equal(panel.childElementCount, 0);
	}
});

test('plugin skills share keyboard navigation and retain focus by identity across refreshes', async () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	using notifications = new TestNotificationService();
	const panel = window.document.body;
	const source = 'builtin:skill-source:ash-release';
	const entries = [skill(source, 'builtIn'), skill(source, 'builtIn', 'notes')];
	using view = new PluginSkills(panel, { source: ExtensionsInputSource.BuiltIn, names: ['review', 'notes'] }, undefined,
		async () => assert.fail('unexpected navigation'), () => { }, {
			onDidChangeSkills: Event.None, readSkillManagement: async () => snapshot(entries),
		} as Partial<IPromptsService> as IPromptsService, notifications, contextMenus);
	await view.refresh();
	const [first, second] = panel.querySelectorAll<HTMLButtonElement>('.ash-customize-row');
	first!.focus();
	first!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
	assert.equal(window.document.activeElement, second);
	entries.reverse();
	await view.refresh();
	assert.equal(window.document.activeElement, panel.querySelector('.ash-customize-row'));
	assert.equal(window.document.activeElement?.getAttribute('aria-label'), 'notes');
});

test('an empty catalog hides the skills tab even when a previous read finishes later', async () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	using notifications = new TestNotificationService();
	using changes = new Emitter<void>();
	const pending = promiseWithResolvers<SkillManagementSnapshot>();
	const states: boolean[] = [];
	let reads = 0;
	using view = new PluginSkills(window.document.body, { source: ExtensionsInputSource.Local, id: 'example' }, undefined,
		async () => assert.fail('unexpected navigation'), visible => states.push(visible), {
			onDidChangeSkills: changes.event,
			readSkillManagement: async () => ++reads === 1 ? pending.promise : snapshot([]),
		} as Partial<IPromptsService> as IPromptsService, notifications, contextMenus);
	const first = view.refresh();
	changes.fire();
	await setImmediate();
	pending.resolve(snapshot([skill('plugin-example:skill-source:review', 'plugin')]));
	await first;
	assert.deepEqual(states, [false]);
	assert.equal(window.document.body.childElementCount, 0);
});
