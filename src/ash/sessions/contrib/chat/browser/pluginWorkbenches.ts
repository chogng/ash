import { getRegisteredIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, observableFromEvent, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { getNLSLanguage, onDidChangeLanguage } from '../../../../nls.js';
import { MenusRegistry } from '../../../../platform/actions/common/actions.js';
import type { SkillDescriptor } from '../../../../platform/agentHost/common/appServerApi.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ExtensionUiTarget, IExtensionManagementService, type ExtensionsBuiltInProvider } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IExtensionApi, type ExtensionDescriptor } from '../../../../platform/extensions/common/extensionApi.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { toSkillSelectors } from '../../../../workbench/contrib/chat/common/skillSelectors.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ISessionPrimaryProviderServices, type SessionProviderServices } from '../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import type { SkillSelectorDefinition } from '../../../../workbench/services/chat/common/chatService.js';
import { Menus } from '../../../browser/menus.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { pointerNavigation } from '../../../services/agentWindow/common/agentWindowService.js';
import { PluginWorkbenchPage, type WorkbenchSpec } from './pluginWorkbenchPage.js';

export type WorkbenchSelectors = IObservable<readonly SkillSelectorDefinition[]>;

/** Only bundled, host-enabled providers can supply executable workbench resources. */
export function workbenchSpec(
	extension: ExtensionDescriptor, generation: number, providers: readonly ExtensionsBuiltInProvider[], skills: readonly SkillDescriptor[],
): WorkbenchSpec | undefined {
	if (extension.sourceKind !== 'builtIn' || !providers.some(p => p.id === extension.id && p.enabled)) return;
	const manifest: unknown = JSON.parse(extension.manifestJson);
	if (!isRecord(manifest) || !Array.isArray(manifest.ashUiTargets) || !manifest.ashUiTargets.includes(ExtensionUiTarget.Agents)) return;
	const plugin = manifest.ashAgentPlugin;
	if (!isRecord(plugin) || !isRecord(plugin.workbench)) return;
	const { version, skill: name, script, style, related = [] } = plugin.workbench;
	if (version !== 1 || !Array.isArray(plugin.skills) || !plugin.skills.includes(name)) return;
	const skill = skills.find(s => s.sourceKind === 'builtIn' && s.id.source === 'builtin:skill-source:ash-release'
		&& s.id.name === name && s.enabled && s.compatible);
	if (!skill || typeof plugin.icon !== 'string' || typeof script !== 'string' || !/^dist\/[a-z0-9-]+\.js$/i.test(script)
		|| typeof style !== 'string' || !/^dist\/[a-z0-9-]+\.css$/i.test(style)) return;
	const servers = plugin.mcpServers ?? [];
	if (!Array.isArray(servers) || !servers.every(id => typeof id === 'string' && /^[a-z0-9-]+$/.test(id))
		|| !Array.isArray(related) || !related.every(id => typeof id === 'string' && /^[a-z0-9-]+\.[a-z0-9.-]+@[a-z0-9.-]+$/.test(id))) return;
	return {
		id: 'sessions.workbench.' + encodeURIComponent(extension.id), extensionId: extension.id, generation,
		title: extension.displayName, version: extension.version, icon: plugin.icon, script, style, skill, servers, related,
	};
}

class Registration extends DisposableStore {
	constructor(readonly revision: string, readonly spec: WorkbenchSpec) { super(); }
}

const activeKey = 'sessions.activePluginWorkbench';

/** One Agent Window page per approved package. The normal sidebar owns pinning and order. */
export class PluginWorkbenches extends Disposable {
	private readonly pages = this._register(new DisposableMap<string, Registration>());
	private readonly mode;
	private request?: CancellationTokenSource;
	readonly selectors = observableValue<readonly SkillSelectorDefinition[]>(this, []);

	constructor(
		@ISessionPrimaryProviderServices private readonly primary: SessionProviderServices,
		@IExtensionApi private readonly catalog: IExtensionApi,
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
				this.log.warn('Cannot refresh plugin workbenches', error);
				this.reconcile([]);
			});
		};
		this._register(primary.prompts.onDidChangeSkills(refresh));
		if (catalog.onDidChange) this._register(catalog.onDidChange(refresh));
		this._register(extensions.onDidChangeInstalled(refresh));
		this._register(onDidChangeLanguage(refresh));
		refresh();
	}

	private async discover(token: CancellationToken): Promise<void> {
		const [catalog, providers, skills] = await Promise.all([
			this.catalog.list('cached'), this.extensions.listBuiltInProviders(), this.primary.prompts.findAgentSkills(token),
		]);
		if (token.isCancellationRequested) return;
		const pages = catalog.extensions.flatMap(extension => {
			const spec = workbenchSpec(extension, catalog.generation, providers.providers, skills);
			if (!spec) return [];
			const revision = JSON.stringify([catalog.generation, extension.packageSha256, spec.skill.contentDigest, getNLSLanguage()]);
			return [{ revision, spec }];
		});
		this.reconcile(pages.filter(({ spec }) => pages.filter(entry => entry.spec.skill.id.name === spec.skill.id.name).length === 1));
	}

	private reconcile(entries: readonly Pick<Registration, 'spec' | 'revision'>[]): void {
		const next = new Map(entries.map(entry => [entry.spec.id, entry]));
		for (const [id, page] of this.pages) {
			if (next.get(id)?.revision === page.revision) continue;
			if (!next.has(id) && this.views.activeCustomView.get()?.id === id) this.views.hideCustomView();
			this.pages.deleteAndDispose(id);
		}
		for (const { spec, revision } of entries) {
			if (this.pages.has(spec.id)) continue;
			const store = new Registration(revision, spec);
			try {
				const page = store.add(new MutableDisposable<IDisposable>());
				store.add(autorun(reader => {
					if (this.mode.read(reader) === 'chat') {
						page.value ??= this.views.registerCustomView({ id: spec.id, ctor: new SyncDescriptor(PluginWorkbenchPage, [spec]), layout: 'embedded' });
					} else {
						if (this.views.activeCustomView.get()?.id === spec.id) this.views.hideCustomView();
						page.clear();
					}
				}));
				store.add(CommandsRegistry.register(spec.id, (_accessor, source) => {
					if (page.value && this.mode.get() === 'chat') this.views.showCustomView(spec.id, source === pointerNavigation ? pointerNavigation : undefined);
				}));
				const icon = getRegisteredIcon(spec.icon, this.layout.mainContainer.ownerDocument) ?? Lxicon.extensions;
				store.add(MenusRegistry.appendMenuItem(Menus.ActivityBar, {
					command: { id: spec.id, title: spec.title, icon, toggled: ContextKeyExpr.equals(activeKey, spec.id) },
					group: 'navigation', order: 46, when: AgentWindowModeContext.isEqualTo('chat'),
				}));
				this.pages.set(spec.id, store);
			} catch (error) {
				store.dispose();
				this.log.warn('Cannot register plugin workbench', spec.extensionId, error);
			}
		}
		this.selectors.set(toSkillSelectors([...this.pages].map(([, page]) => page.spec.skill)), undefined);
	}
}
