import assert from 'node:assert/strict';
import { test } from 'mocha';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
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
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { productLanguagePackCatalogs } from '../../../../services/localization/common/localizationCatalogs.js';
import { IAppServerRemoteAgentService } from '../../../../services/remote/common/appServerRemoteAgentService.js';
import { AgentDefinitionsSettingsId } from '../../common/preferences.js';
import '../../browser/preferences.contribution.js';
import { ManagementFormRenderer, SettingsRenderer } from '../../browser/settingsTree.js';
import { getSettingsSections, SettingsTreeModel, type SettingsSectionReference } from '../../browser/settingsTreeModels.js';
import type { ISetting } from '../../../../services/preferences/common/preferences.js';

function definition(name: string, launch: AgentRoleDefinition['launch'] = 'host'): AgentRoleDefinition {
	return {
		name, description: `${name} description`, launch, source: { type: 'builtIn' }, contentDigest: name,
		callers: [], delegates: null, model: null, tools: [], disallowedTools: [], requiredTools: [],
		delegationTools: null, disallowedDelegationTools: [], requiredDelegationTools: [],
		skills: null, requiredSkills: [], instructions: [], prompt: `Instructions for ${name}`,
	};
}

class RolesFixture extends DisposableStore {
	public readonly root = browserEnvironment.window.document.createElement('div');
	public readonly services = this.add(new InstantiationService());
	public readonly connection = this.add(new Emitter<RemoteConnectionState>());
	public readonly inputs: IResourceEditorInput[] = [];
	public catalog: AgentRoleCatalog = {
		agents: [definition('reviewer'), definition('team/coordinator', 'workflow'), {
			...definition('reviewer', 'any'), source: { type: 'directory', id: 'project' },
			resource: URI.file('/workspace/.ash/agents/reviewer.md'), contentDigest: 'custom-reviewer', prompt: 'Instructions for the custom reviewer',
		}], diagnostics: [],
	};
	public pending: Promise<AgentRoleCatalog> | undefined;
	public readonly form: ManagementFormRenderer;
	public readonly model = this.add(new SettingsTreeModel<ISetting | SettingsSectionReference>());
	public readonly renderer: SettingsRenderer;
	public readonly render: () => void;

	constructor() {
		super();
		browserEnvironment.window.document.body.append(this.root);
		this.add(toDisposable(() => this.root.remove()));
		this.services.registerInstance(IAgentSessionService, {
			readRoleCatalog: async () => { const pending = this.pending; this.pending = undefined; return pending ?? this.catalog; },
		} as IAgentSessionService);
		this.services.registerInstance(IEditorService, { openEditor: async input => { this.inputs.push(input); } } as IEditorService);
		this.services.registerInstance(IAppServerRemoteAgentService, { onDidChangeConnectionState: this.connection.event, onDidChangeConnection: Event.None } as IAppServerRemoteAgentService);
		this.services.registerInstance(IConfigurationService, this.add(new InMemoryConfigurationService()));
		this.services.registerInstance(IContextKeyService, this.add(new ContextKeyService()));
		this.services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => 'Accessibility help' } as unknown as IAccessibleViewService);
		this.services.registerInstance(IContextViewService, this.add(new BrowserContextViewService(this.root)));
		this.services.registerInstance(IContextMenuService, { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu() { }, hideContextMenu() { } });
		const section = getSettingsSections('workbench').find(section => section.id === AgentDefinitionsSettingsId);
		assert.ok(section && 'model' in section);
		const roles = this.add(this.services.createInstance(section.model));
		const openResource = async (resource: URI) => { await this.services.get(IEditorService).openEditor({ resource }); };
		this.form = this.add(this.services.createInstance(ManagementFormRenderer, { container: this.root, openResource }, roles, section.accessibleViewProviderId, section.accessibilityVerbositySettingId));
		this.renderer = this.add(this.services.createInstance(SettingsRenderer, this.root, { onStatus() { } }));
		this.add(this.renderer.registerPages([this.form]));
		this.add(this.renderer.createTree(this.root, {
			model: this.model, rootClassName: 'settings', groupClassName: 'settings-group', groupDescriptionClassName: 'settings-description', itemsClassName: 'settings-items',
		}));
		this.render = () => {
			this.model.setChildren(this.form.getNodes());
			this.renderer.updatePageVisibility(this.model, true);
		};
		this.add(this.form.onDidChange(this.render));
	}
}

const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

test('Settings search discovers individual Agent records by name and exact node ID', async () => {
	using f = new RolesFixture();
	f.catalog = { ...f.catalog, agents: [...f.catalog.agents, { ...f.catalog.agents[2]!, source: { type: 'directory', id: 'other/project' } }] };
	f.model.setQuery('reviewer');
	f.render();
	assert.equal(f.model.visibleItems.length, 0);
	await settle();
	assert.deepEqual(f.model.visibleItems.map(item => item.id), ['agents.definitions/project/reviewer', 'agents.definitions/other%2Fproject/reviewer']);
	f.model.setQuery('@id:agents.definitions/project/reviewer');
	assert.deepEqual(f.model.visibleItems.map(item => item.id), ['agents.definitions/project/reviewer']);
	assert.equal(f.root.querySelectorAll('details[data-settings-tree-item-id]').length, 1);
});

test('Agent settings only show custom definitions and keep their editor links current', async () => {
	using f = new RolesFixture();
	f.render(); await settle();
	assert.deepEqual([...f.root.querySelectorAll('h4')].map(node => node.textContent), ['Custom Agents']);
	assert.equal(f.root.querySelectorAll('details.ash-settings-record').length, 1);
	assert.deepEqual(f.model.visibleItems.map(item => item.id), ['agents.definitions', 'agents.definitions/project/reviewer']);
	f.model.setQuery('team/coordinator');
	assert.equal(f.model.visibleItems.length, 0, 'Internal workflow roles are not searchable in settings');
	f.model.setQuery('');
	const custom = f.root.querySelector<HTMLDetailsElement>('details.ash-settings-record')!;
	custom.open = true;
	const edit = custom.querySelector<HTMLButtonElement>('button')!;
	edit.click(); await settle();
	assert.deepEqual(f.inputs.map(input => input.resource.toString()), ['file:///workspace/.ash/agents/reviewer.md']);
	// A fresh snapshot with the same digest retains DOM and keeps actions usable.
	f.catalog = { ...f.catalog, agents: f.catalog.agents.map(role => ({ ...role })) };
	const refresh = f.root.querySelector<HTMLButtonElement>('button')!;
	refresh.click(); await settle();
	assert.equal(f.root.querySelector('details.ash-settings-record'), custom);
	assert.equal(custom.open, true);
	// Source metadata can change without changing the definition's content digest.
	f.catalog = {
		...f.catalog, agents: f.catalog.agents.map(role => role.source.type === 'directory'
			? { ...role, resource: URI.file('/renamed/.ash/agents/reviewer.md') } : role)
	};
	refresh.click(); await settle();
	f.root.querySelector<HTMLButtonElement>('details.ash-settings-record button')!.click(); await settle();
	assert.equal(f.inputs[1]?.resource.toString(), 'file:///renamed/.ash/agents/reviewer.md');
	f.catalog = { ...f.catalog, agents: f.catalog.agents.map(role => role.source.type === 'directory' ? { ...role, resource: undefined } : role) };
	refresh.click(); await settle();
	assert.equal(f.root.querySelector('details.ash-settings-record button'), null);
});

test('Agent settings retire late reads on disconnect, report diagnostics and provide accessible content', async () => {
	using f = new RolesFixture();
	const late = new DeferredPromise<AgentRoleCatalog>();
	f.pending = late.p;
	f.render();
	f.connection.fire('disconnected');
	await late.complete(f.catalog); await settle();
	assert.equal(f.root.querySelectorAll('details.ash-settings-record').length, 0);
	assert.match(f.root.textContent!, /Connect to App Server/);
	f.catalog = { ...f.catalog, diagnostics: ['broken.md: invalid frontmatter'] };
	f.connection.fire('connected'); await settle();
	assert.match(f.root.textContent!, /broken.md: invalid frontmatter/);
	const summary = f.root.querySelector('summary')!; summary.focus();
	const providers = AccessibleViewRegistry.getImplementations().filter(provider => provider.name.startsWith('settingsSection-'));
	assert.equal(providers.length, 2);
	const help = f.services.invokeFunction(accessor => providers.find(provider => provider.type === AccessibleViewType.Help)!.getProvider(accessor))!;
	assert.match(help.provideContent(), /accessible view lists custom Agents/);
	const view = f.services.invokeFunction(accessor => providers.find(provider => provider.type === AccessibleViewType.View)!.getProvider(accessor))!;
	assert.match(view.provideContent(), /Instructions for the custom reviewer/);
	assert.doesNotMatch(view.provideContent(), /Instructions for reviewer|team\/coordinator/);
	help.dispose(); view.dispose(); assert.equal(browserEnvironment.window.document.activeElement, summary);
	f.form.dispose();
	assert.equal(AccessibleViewRegistry.getImplementations().some(provider => provider.name.startsWith('settingsSection-')), false);
});

test('Agent settings use the Chinese catalog for controls and accessibility help', async () => {
	const catalog = productLanguagePackCatalogs.find(pack => pack.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, args) => formatNlsMessage(catalog.bundles[bundle]?.[key] ?? fallback, args));
	try {
		using f = new RolesFixture(); f.render(); await settle();
		assert.deepEqual([...f.root.querySelectorAll('h4')].map(node => node.textContent), ['自定义 Agent']);
		assert.match(f.root.textContent!, /编辑定义/);
		assert.match(f.root.textContent!, /保存后刷新/);
	} finally { resetNlsResolver(); }
});
