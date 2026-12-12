import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IPluginManagementService, type PluginInstallation, type PluginPackageView } from '../../../../platform/extensionManagement/common/pluginManagementService.js';
import type { IWorkspace } from '../../../../platform/workspace/common/workspace.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IMcpServerManagementService } from '../../../../platform/mcp/common/mcpServerManagementService.js';
import { IMcpServerStatusService } from '../../../../platform/mcp/common/mcpServerStatusService.js';
import type { INativeHostApi } from '../../../../platform/native/common/nativeHost.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../common/contributions.js';
import { INativeHostService } from '../../../common/services.js';
import { ILanguageModelToolsService } from '../../chat/common/tools/languageModelToolsService.js';
import { reviewLocalExtensionPermissions } from '../browser/agentPluginActions.js';
import { describeMcpServerState } from '../browser/extensionsActions.js';
import { IExtensionHostDebugService, type DevelopmentLaunch } from '../../../../platform/debug/common/extensionHostDebug.js';
import { DevelopmentExtensionLoader } from '../../../services/extensions/electron-browser/developmentExtensionLoader.js';

export function registerDevelopmentProject(source: (accessor: ServicesAccessor) => () => IWorkspace): void {
	registerWorkbenchContribution('workbench.contrib.developmentProject', WorkbenchPhase.AfterRestored, accessor => {
		const lifetime = new DisposableStore();
		const services = accessor.get(IInstantiationService);
		const debug = accessor.get(IExtensionHostDebugService);
		void debug.getDevelopmentProject().then(async project => {
			if (!project || lifetime.isDisposed) return;
			try {
				const controller = lifetime.add(services.createInstance(DevelopmentProject, project, services.invokeFunction(source)));
				await controller.start();
			} catch (error) {
				if (!lifetime.isDisposed) await debug.report({ id: project.id, kind: 'error', message: String(error).slice(0, 4096) });
			}
		}).catch(error => console.error('Extension development window', error));
		return lifetime;
	});
}

class DevelopmentProject extends Disposable {
	private readonly activation = this._register(new DisposableStore());
	private readonly loader: DevelopmentExtensionLoader;
	private openedAgents = false;

	constructor(
		private readonly project: DevelopmentLaunch,
		source: () => IWorkspace,
		@IInstantiationService instantiation: IInstantiationService,
		@IExtensionHostDebugService private readonly debug: IExtensionHostDebugService,
		@IPluginManagementService private readonly plugins: IPluginManagementService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@INativeHostService private readonly host: INativeHostApi,
		@ILanguageModelToolsService private readonly tools: ILanguageModelToolsService,
		@IMcpServerManagementService private readonly mcp: IMcpServerManagementService,
		@IMcpServerStatusService private readonly status: IMcpServerStatusService,
	) {
		super();
		this.loader = this._register(instantiation.createInstance(DevelopmentExtensionLoader, project, source, {
			review: (plugin: PluginPackageView) => this.review(plugin),
			loaded: (plugin: PluginPackageView, hasMcpServers: boolean) => this.loaded(plugin, hasMcpServers),
			report: (message: string, error?: boolean) => this.report(message, error),
		}));
		this._register(debug.onReload(id => { if (project.id === id) this.loader.reload(); }));
	}

	async start(): Promise<void> {
		this.report(localize('extensionDevelopment.window', 'Extension development window · {0}', this.project.root));
		await this.loader.start();
	}

	private report(message: string, error = false): void {
		if (this.isDisposed) return;
		if (error) this.notifications.error(message);
		void this.debug.report({ id: this.project.id, kind: error ? 'error' : 'output', message: message.slice(0, 4096) }).catch(() => undefined);
	}

	private async review(plugin: PluginPackageView): Promise<void> {
		this.report(localize('extensionDevelopment.review', 'Review the requested permissions for {0} in the development window.', plugin.id));
		await reviewLocalExtensionPermissions(plugin, this.plugins, this.dialogs, { development: true });
	}

	private async loaded(plugin: PluginPackageView, hasMcpServers: boolean): Promise<void> {
		this.activation.clear();
		if (this.project.target === 'both' && !this.openedAgents) {
			await this.host.openAgentsWindow();
			this.openedAgents = true;
		}
		const message = localize('extensionDevelopment.loaded', 'Extension development · Loaded {0} {1} ({2})', plugin.id, plugin.version, plugin.digest.slice(-12));
		this.report(message);
		this.notifications.info(message);
		if (!hasMcpServers) return;
		if (!this.status.isAvailable) {
			this.report(localize({ bundle: 'ash.extensions', key: 'mcpStatusUnavailable' }, 'MCP server status is unavailable.'), true);
			return;
		}
		// Enabling the package starts discovery. The catalog can be published
		// after the initial status read without another configuration change.
		let last: string | undefined;
		let generation = 0;
		const failed = (error: unknown) => {
			if (this.loader.isCurrent(plugin)) this.report(localize({ bundle: 'ash.extensions', key: 'mcpStatusReadFailed' }, 'Could not load MCP server status: {0}', String(error)), true);
		};
		const refresh = () => {
			const current = ++generation;
			void this.describeMcp(plugin).then(message => {
				if (generation !== current || !this.loader.isCurrent(plugin) || last === message) return;
				last = message;
				if (message) this.report(message);
			}).catch(failed);
		};
		this.activation.add(this.mcp.onDidChange(refresh));
		this.activation.add(this.tools.onDidChangeTools(refresh));
		if (this.tools.isAvailable) void this.tools.refresh().catch(failed);
		else refresh();
	}

	private async describeMcp(installed: PluginInstallation): Promise<string> {
		const { servers } = await this.status.read();
		const tools = Array.from(this.tools.getAllToolsIncludingDisabled());
		return servers.filter(entry => entry.id.startsWith('plugin:' + installed.id + ':mcp:')).map(server => {
			const names = tools.filter(tool => tool.sourceDetails.includes(server.id)).map(tool => tool.toolReferenceName);
			return localize('extensionDevelopment.tools', '{0} · {1} · MCP tools ({2}) {3}', server.displayName, describeMcpServerState(server.state), server.toolCount, names.join(', '));
		}).join('\n');
	}
}
