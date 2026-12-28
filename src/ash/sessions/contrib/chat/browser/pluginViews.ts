import { getRegisteredIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, observableFromEvent, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { getNLSLanguage, onDidChangeLanguage } from '../../../../nls.js';
import { MenusRegistry } from '../../../../platform/actions/common/actions.js';
import type { SkillDescriptor } from '../../../../platform/agentHost/common/appServerApi.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ExtensionUiTarget, IExtensionManagementService, type ExtensionsInstalledPackage } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IPluginManagementService, type PluginPackageView } from '../../../../platform/extensionManagement/common/pluginManagementService.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { toSkillSelectors } from '../../../../workbench/contrib/chat/common/skillSelectors.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ISessionPrimaryProviderServices, type ISessionProviderServices } from '../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import type { SkillSelectorDefinition } from '../../../../workbench/services/chat/common/chatService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { pointerNavigation } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { pluginViewAsset, parsePluginView, type PluginViewOwner, type PluginViewSpec } from './pluginViewModel.js';
import { PluginView } from './pluginView.js';

export type PluginViewSelectors = IObservable<readonly SkillSelectorDefinition[]>;

function isPluginViewSkill(skill: SkillDescriptor): boolean {
	return skill.enabled && skill.compatible && pluginViewAsset(skill) !== undefined
		&& (skill.sourceKind === 'plugin' || skill.sourceKind === 'extensions');
}

// Bind to the host-issued source and the actual installation, never to an author-supplied package ID.
export function pluginViewOwner(skill: SkillDescriptor, local: readonly PluginPackageView[], installed: readonly ExtensionsInstalledPackage[]): PluginViewOwner | undefined {
	if (!isPluginViewSkill(skill)) return;
	const { name, source } = skill.id;
	if (skill.sourceKind === 'plugin') {
		const item = local.find(p => source === `plugin-${p.id}:skill-source:${name}`);
		if (!item?.effective || !item.granted || !item.enabled || item.revoked || !item.uiTargets?.includes(ExtensionUiTarget.Agents)) return;
		return { id: item.id, title: item.displayName, version: item.version, digest: item.digest, local: true, servers: item.mcpServers?.map(server => server.id) ?? [] };
	}
	if (skill.sourceKind === 'extensions') {
		const item = installed.find(p => p.state === 'installed' && source === `extension_packages-${p.package.id}:skill-source:${name}`);
		if (item?.summary?.packageType !== 'plugin' || !item.summary.uiTargets?.includes(ExtensionUiTarget.Agents)
			|| !item.capabilities.some(c => c.kind === 'skill' && c.id === name)) return;
		return { ...item.package, title: item.summary.displayName, local: false, servers: item.capabilities.filter(c => c.kind === 'mcp').map(c => c.id) };
	}
	return undefined;
}

class Registration extends DisposableStore {
	constructor(readonly revision: string, readonly spec: PluginViewSpec) { super(); }
}

const activeKey = 'sessions.activePluginView';

/** One Agent Window view per approved package. The normal sidebar owns pinning and order. */
export class PluginViews extends Disposable {
	private readonly registrations = this._register(new DisposableMap<string, Registration>());
	private readonly mode;
	private request?: CancellationTokenSource;
	readonly selectors = observableValue<readonly SkillSelectorDefinition[]>(this, []);

	constructor(
		@ISessionPrimaryProviderServices private readonly primary: ISessionProviderServices,
		@IPluginManagementService private readonly plugins: IPluginManagementService,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@ICustomViewService private readonly views: ICustomViewService,
		@IContextKeyService contexts: IContextKeyService,
		@ILayoutService private readonly layout: ILayoutService,
		@ILogService private readonly log: ILogService,
	) {
		super();
		const selected = contexts.createKey<string>(activeKey, '');
		this._register(toDisposable(() => { selected.reset(); this.request?.dispose(true); }));
		this._register(autorun(reader => selected.set(views.activeCustomView.read(reader)?.id ?? '')));
		this.mode = observableFromEvent(this, contexts.onDidChangeContext, () => contexts.getValue(AgentWindowModeContext.key));
		const refresh = () => {
			this.request?.dispose(true);
			this.request = new CancellationTokenSource();
			const { token } = this.request;
			void this.discover(token).catch(error => {
				if (token.isCancellationRequested) return;
				this.log.warn('Cannot refresh plugin views', error);
				this.reconcile([]);
			});
		};
		this._register(primary.prompts.onDidChangeSkills(refresh));
		this._register(plugins.onDidChange(refresh));
		this._register(extensions.onDidChangeInstalled(refresh));
		this._register(onDidChangeLanguage(refresh));
		refresh();
	}

	private async discover(token: CancellationToken): Promise<void> {
		const prompts = this.primary.prompts;
		const discovered = await prompts.findAgentSkills(token);
		const uniqueNames = new Set(toSkillSelectors(discovered).map(selector => selector.name));
		const skills = discovered.filter(skill => isPluginViewSkill(skill) && uniqueNames.has(skill.id.name));
		if (token.isCancellationRequested) return;
		const [local, installed] = await Promise.all([
			skills.some(s => s.sourceKind === 'plugin') ? this.plugins.list().then(c => c.packages) : [],
			skills.some(s => s.sourceKind === 'extensions') ? this.extensions.listInstalled() : [],
		]);
		if (token.isCancellationRequested) return;
		const ids = new Map<string, number>();
		const candidates = skills.flatMap(skill => {
			const owner = pluginViewOwner(skill, local, installed);
			if (!owner) return [];
			// Keep persisted sidebar order and pinning across the view API rename.
			const id = 'sessions.workbench.' + encodeURIComponent(owner.id);
			ids.set(id, (ids.get(id) ?? 0) + 1);
			const revision = JSON.stringify([owner.digest, skill.id, skill.contentDigest, getNLSLanguage()]);
			return [{ skill, owner, id, revision }];
		});
		const registrations = await Promise.all(candidates.map(async ({ skill, owner, id, revision }) => {
			// Neither a sidebar command nor a draft selector may have two owners.
			if (ids.get(id) !== 1) return;
			const previous = this.registrations.get(id);
			if (previous?.revision === revision) return { revision, spec: previous.spec };
			try {
				const asset = pluginViewAsset(skill);
				if (!asset) return;
				const resource = URI.joinPath(skill.uri, '..', 'assets', asset.file);
				const { content } = await prompts.parseNew(resource, token);
				return { revision, spec: parsePluginView(content, id, owner, skill) };
			} catch (error) {
				if (!token.isCancellationRequested) this.log.warn('Invalid plugin view', owner.id, error);
				return undefined;
			}
		}));
		if (token.isCancellationRequested) return;
		this.reconcile(registrations.filter(registration => registration !== undefined));
	}

	private reconcile(entries: readonly Pick<Registration, 'spec' | 'revision'>[]): void {
		const next = new Map(entries.map(entry => [entry.spec.id, entry]));
		for (const [id, registration] of this.registrations) {
			if (next.get(id)?.revision === registration.revision) continue;
			if (this.views.activeCustomView.get()?.id === id) this.views.hideCustomView();
			this.registrations.deleteAndDispose(id);
		}
		for (const { spec, revision } of entries) {
			if (this.registrations.has(spec.id)) continue;
			const store = new Registration(revision, spec);
			try {
				const registration = store.add(new MutableDisposable<IDisposable>());
				store.add(autorun(reader => {
					if (this.mode.read(reader) === 'chat') {
						registration.value ??= this.views.registerCustomView({ id: spec.id, ctor: new SyncDescriptor(PluginView, [spec]), layout: 'catalog' });
					} else {
						if (this.views.activeCustomView.get()?.id === spec.id) this.views.hideCustomView();
						registration.clear();
					}
				}));
				store.add(CommandsRegistry.register(spec.id, (_accessor, source) => {
					if (registration.value && this.mode.get() === 'chat') this.views.showCustomView(spec.id, source === pointerNavigation ? pointerNavigation : undefined);
				}));
				const icon = getRegisteredIcon(spec.icon, this.layout.mainContainer.ownerDocument) ?? Lxicon.extensionsLarge;
				store.add(MenusRegistry.appendMenuItem(Menus.ActivityBar, {
					command: { id: spec.id, title: spec.owner.title, icon, tags: spec.tags, toggled: ContextKeyExpr.equals(activeKey, spec.id) },
					group: 'navigation', order: 46, when: AgentWindowModeContext.isEqualTo('chat'),
				}));
				this.registrations.set(spec.id, store);
			} catch (error) {
				store.dispose();
				this.log.warn('Cannot register plugin view', spec.owner.id, error);
			}
		}
		this.selectors.set(toSkillSelectors([...this.registrations].map(([, registration]) => registration.spec.skill)), undefined);
	}
}
