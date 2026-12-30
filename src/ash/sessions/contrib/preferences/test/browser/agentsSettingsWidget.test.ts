import assert from 'node:assert/strict';
import { test } from 'mocha';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { formatNlsMessage, resetNlsResolver, setNlsResolver } from '../../../../../nls.js';
import { IAccessibleViewService, AccessibleViewType } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import type { AgentRoleCatalog, AgentRoleDefinition } from '../../../../../platform/agentHost/common/agent.js';
import { IAgentSessionService } from '../../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { BrowserContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import type { RemoteConnectionState } from '../../../../../platform/remote/common/remote.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { productLanguagePackCatalogs } from '../../../../../workbench/services/localization/common/localizationCatalogs.js';
import { IAppServerRemoteAgentService } from '../../../../../workbench/services/remote/common/appServerRemoteAgentService.js';
import { teamsSettingsSection } from '../../browser/sessionsPreferences.js';
import { AgentDefinitionsSettingsId } from '../../../../../workbench/contrib/preferences/common/preferences.js';
import '../../../../../workbench/contrib/preferences/browser/preferences.contribution.js';
import { createContributedSettingsSection, ManagementFormRenderer, SettingsRenderer } from '../../../../../workbench/contrib/preferences/browser/settingsTree.js';
import { getSettingsSections, SettingsTreeModel, type SettingsSectionReference } from '../../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import type { ISetting } from '../../../../../workbench/services/preferences/common/preferences.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { Team } from '../../../../../workbench/services/teams/common/team.js';
import { ITeamsManagementService } from '../../../../../workbench/services/teams/common/teamsManagement.js';

function definition(source: AgentRoleDefinition['source']): AgentRoleDefinition {
	return {
		name: 'reviewer', description: 'Reviews changes', launch: 'any', source,
		contentDigest: source.type, prompt: `Instructions from ${source.type}`,
		callers: [], delegates: null, model: null, tools: [], disallowedTools: [], requiredTools: [],
		delegationTools: null, disallowedDelegationTools: [], requiredDelegationTools: [],
		skills: null, requiredSkills: [], instructions: [],
		...(source.type === 'directory' ? { resource: URI.file('/workspace/.ash/agents/reviewer.md') } : {}),
	};
}

class AgentsFixture extends DisposableStore {
	readonly root = browserEnvironment.window.document.createElement('div');
	readonly services = this.add(new InstantiationService());
	readonly model = this.add(new SettingsTreeModel<ISetting | SettingsSectionReference>());
	readonly connection = this.add(new Emitter<RemoteConnectionState>());
	catalog: AgentRoleCatalog = {
		agents: [definition({ type: 'builtIn' }), definition({ type: 'directory', id: 'project' })], diagnostics: [],
	};
	readonly team: Team = {
		teamId: 'team:reviews', name: 'Review team', description: 'Independent reviews', revision: 1,
		status: 'active', coordinatorId: 'agent:lead', members: [{
			agentId: 'agent:lead', name: 'Lead reviewer', responsibility: 'Review the result',
			role: { type: 'exact', name: 'reviewer', source: { type: 'directory', id: 'project' } },
		}, {
			agentId: 'agent:built-in', name: 'Built-in reviewer', responsibility: 'Provide a second review',
			role: { type: 'exact', name: 'reviewer', source: { type: 'builtIn' } },
		}],
	};
	pending: Promise<AgentRoleCatalog> | undefined;
	roleReads = 0;
	teamReads = 0;

	constructor() {
		super();
		browserEnvironment.window.document.body.append(this.root);
		this.add(toDisposable(() => this.root.remove()));
		this.services.registerInstance(IAgentSessionService, {
			readRoleCatalog: async () => {
				this.roleReads++;
				const pending = this.pending;
				this.pending = undefined;
				return pending ?? this.catalog;
			},
		} as IAgentSessionService);
		this.services.registerInstance(IEditorService, { openEditor: async () => undefined } as unknown as IEditorService);
		this.services.registerInstance(IAppServerRemoteAgentService, { onDidChangeConnectionState: this.connection.event, onDidChangeConnection: Event.None } as IAppServerRemoteAgentService);
		this.services.registerInstance(IConfigurationService, this.add(new InMemoryConfigurationService()));
		this.services.registerInstance(IContextKeyService, this.add(new ContextKeyService()));
		this.services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => 'Accessibility help' } as unknown as IAccessibleViewService);
		this.services.registerInstance(ITeamsManagementService, {
			teams: observableValue<readonly Team[]>('teams', [this.team]),
			refresh: async () => { this.teamReads++; },
			listRuns: async () => [], listMessages: async () => [{
				messageId: 'message:one', teamId: this.team.teamId, runId: null,
				senderId: 'agent:lead', receiverId: null, text: 'Keep the decision', createdAtUnixMs: 0,
			}],
		} as unknown as ITeamsManagementService);
		this.services.registerInstance(ISessionsService, { onDidChange: Event.None } as unknown as ISessionsService);
		this.services.registerInstance(IQuickInputService, {} as IQuickInputService);
	}

	create(): { setVisible(visible: boolean): void; dispose(): void; } {
		const resources = this.add(new DisposableStore());
		this.services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(this.root)));
		this.services.registerInstance(IContextMenuService, { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu() { }, hideContextMenu() { } });
		const section = getSettingsSections('sessions').find(section => section.id === AgentDefinitionsSettingsId);
		assert.ok(section && 'model' in section);
		const roles = resources.add(this.services.createInstance(section.model));
		const form = resources.add(this.services.createInstance(ManagementFormRenderer, this.root, roles, section.accessibleViewProviderId, section.accessibilityVerbositySettingId));
		const renderer = resources.add(this.services.createInstance(SettingsRenderer, this.root, { onStatus() { } }));
		const teams = createContributedSettingsSection(this.services, resources, this.root, 'sessions', teamsSettingsSection, { requestItemReveal: request => renderer.requestItemReveal(request) });
		resources.add(renderer.registerPages([form, teams]));
		const tree = resources.add(renderer.createTree(this.root, {
			model: this.model, rootClassName: 'settings', groupClassName: 'settings-group', groupDescriptionClassName: 'settings-description', itemsClassName: 'settings-items',
		}));
		let visible = false;
		const render = (): void => {
			this.model.setChildren(visible ? [...form.getNodes(), ...teams.getNodes()] : []);
			renderer.updatePageVisibility(this.model, visible);
		};
		resources.add(form.onDidChange(render));
		resources.add(teams.onDidChange(render));
		resources.add(form.onDidRequestReveal!(id => {
			tree.setQuery('');
			render();
			if (id !== undefined) tree.revealItem(id);
		}));
		return {
			setVisible(value) { visible = value; render(); },
			dispose: () => resources.dispose(),
		};
	}

	button(label: string): HTMLElement {
		const button = [...this.root.querySelectorAll<HTMLElement>('button, summary')].find(button => button.textContent === label);
		assert.ok(button, `Missing button: ${label}`);
		return button;
	}
}

const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

test('Agents shows custom roles and teams together and reveals the exact custom member role', async () => {
	using f = new AgentsFixture();
	const panel = f.create();
	assert.equal(f.roleReads, 0);
	assert.equal(f.teamReads, 0);
	panel.setVisible(true);
	await settle();
	assert.equal(f.root.querySelector('[role="tablist"]'), null);
	assert.doesNotMatch(f.root.textContent!, /Instructions from builtIn/);
	f.button('Review team · 2').click();
	await settle();
	const teamId = 'agents.teams.team%3Areviews';
	const team = f.root.querySelector<HTMLDetailsElement>(`[data-settings-tree-item-id="${teamId}"]`)!;
	assert.match(team.textContent!, /Keep the decision/);
	assert.equal([...team.querySelectorAll('button')].filter(button => button.textContent === 'View role').length, 1);
	f.model.setQuery(`@id:${teamId}`);
	assert.deepEqual(f.model.visibleItems.map(item => item.id), [teamId]);
	f.button('View role').click();
	await settle();
	assert.equal(f.model.query, '');
	const custom = f.root.querySelector<HTMLDetailsElement>('details.ash-settings-record')!;
	assert.equal(custom.open, true);
	assert.equal(browserEnvironment.window.document.activeElement, custom.querySelector('summary'));
	assert.equal(team.open, true);
});

test('Agents retires pending role reads when the category is hidden', async () => {
	using f = new AgentsFixture();
	const late = new DeferredPromise<AgentRoleCatalog>();
	f.pending = late.p;
	const panel = f.create();
	panel.setVisible(true);
	panel.setVisible(false);
	await late.complete(f.catalog);
	await settle();
	assert.equal(f.root.querySelectorAll('details.ash-settings-record').length, 0);
	panel.setVisible(true);
	await settle();
	assert.equal(f.root.querySelectorAll('details.ash-settings-record').length, 1);
});

test('Agents reports a missing member role instead of revealing a same-name definition from another source', async () => {
	using f = new AgentsFixture();
	f.catalog = { agents: [definition({ type: 'builtIn' })], diagnostics: [] };
	const panel = f.create();
	panel.setVisible(true);
	await settle();
	f.button('Review team · 2').click();
	await settle();
	f.button('View role').click();
	await settle();
	assert.match(f.root.textContent!, /The role is no longer available: reviewer/);
	assert.equal(f.root.querySelector('details.ash-settings-record'), null);
	assert.equal(browserEnvironment.window.document.activeElement, f.button('Refresh definitions'));
});

test('Agents provides Team help and readable discussion and disposes its scoped providers', async () => {
	using f = new AgentsFixture();
	const panel = f.create();
	panel.setVisible(true);
	await settle();
	f.button('Review team · 2').click();
	await settle();
	const post = f.button('Post message');
	post.focus();
	const providers = AccessibleViewRegistry.getImplementations().filter(provider => provider.name.startsWith('settingsSection-'));
	const help = f.services.invokeFunction(accessor => providers.filter(provider => provider.type === AccessibleViewType.Help)
		.map(provider => provider.getProvider(accessor)).find(Boolean))!;
	assert.match(help.provideContent(), /Use Tab to move through Custom Agents and Teams/);
	assert.match(help.provideContent(), /snapshots/);
	const view = f.services.invokeFunction(accessor => providers.filter(provider => provider.type === AccessibleViewType.View)
		.map(provider => provider.getProvider(accessor)).find(Boolean))!;
	assert.match(view.provideContent(), /Lead reviewer: Review the result · reviewer · Lead/);
	assert.match(view.provideContent(), /Keep the decision/);
	help.dispose();
	view.dispose();
	assert.equal(browserEnvironment.window.document.activeElement, post);
	panel.dispose();
	assert.ok(!AccessibleViewRegistry.getImplementations().some(provider => providers.includes(provider)));
});

test('Agents localizes management headings and help with the Chinese catalog', async () => {
	const catalog = productLanguagePackCatalogs.find(pack => pack.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, args) => formatNlsMessage(catalog.bundles[bundle]?.[key] ?? fallback, args));
	try {
		using f = new AgentsFixture();
		f.create().setVisible(true);
		await settle();
		assert.equal(f.root.querySelector('[data-settings-tree-item-id="agents.teams"] h4')?.textContent, '团队');
		f.button('新建团队').focus();
		const help = f.services.invokeFunction(accessor => AccessibleViewRegistry.getImplementations()
			.filter(provider => provider.name.startsWith('settingsSection-') && provider.type === AccessibleViewType.Help)
			.map(provider => provider.getProvider(accessor)).find(Boolean))!;
		assert.match(help.provideContent(), /按 Tab 在自定义 Agent 和团队控件之间移动/);
		help.dispose();
	} finally { resetNlsResolver(); }
});
