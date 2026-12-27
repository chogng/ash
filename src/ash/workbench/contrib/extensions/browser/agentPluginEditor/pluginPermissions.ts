import { h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ExtensionUiTarget, IExtensionManagementService } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IMcpServerStatusService } from '../../../../../platform/mcp/common/mcpServerStatusService.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { ExtensionsInputSource } from '../../common/extensionsInput.js';
import type { ExtensionFeatureContext, ExtensionPackage } from '../extensionFeatures.js';
import { getMarketplaceMcpServerId } from '../extensionsActions.js';
import { declaresToolPermissions, installedToolModel, type BuiltInAgentPlugin, type PluginToolModel } from './agentPluginItems.js';
import { builtInPluginRegistry } from './builtInPluginRegistry.js';
import { PluginToolPermissions } from './pluginToolPermissions.js';

type PermissionState =
	| { readonly kind: 'loading' | 'failed' | 'empty'; }
	| { readonly kind: 'ready'; readonly model: PluginToolModel; readonly plugin?: BuiltInAgentPlugin; };

type McpSource = { readonly kind: 'mcp'; readonly serverIds: readonly string[]; readonly installationId?: string; };
type PermissionSource = PermissionState | McpSource;

/** Eligibility comes from the package. Only a resolved backend snapshot can supply editable rows. */
export function permissionSource(pkg: ExtensionPackage, packageType: string, target: ExtensionUiTarget): PermissionSource | undefined {
	if (target !== ExtensionUiTarget.Agents || pkg.source === ExtensionsInputSource.Local) { return undefined; }
	if (pkg.source === ExtensionsInputSource.BuiltIn) {
		const { plugin, backend } = pkg;
		if (!plugin) { return undefined; }
		if (!backend) { return pkg.providerState && declaresToolPermissions(plugin) ? { kind: pkg.providerState } : undefined; }
		const { tools, id, connectorId } = backend.provider.get();
		if (!tools) { return declaresToolPermissions(plugin) ? { kind: 'failed' } : undefined; }
		if (tools.length) { return { kind: 'ready', model: backend, plugin }; }
		const account = builtInPluginRegistry.get(id)?.account;
		return connectorId && account?.connectorId === connectorId && account.mcpServerId
			? { kind: 'mcp', serverIds: [account.mcpServerId] } : { kind: 'empty' };
	}

	const { installation } = pkg;
	if (pkg.enabled === false || installation?.state !== 'installed') { return undefined; }
	const type = installation.summary?.packageType ?? pkg.details?.packageType ?? packageType;
	if (type === 'skill' || type === 'editorExtension' || type === 'editor') { return undefined; }
	const serverIds = installation.capabilities.filter(item => item.kind === 'mcp')
		.map(item => getMarketplaceMcpServerId(installation.package.id, item.id));
	if (!serverIds.length) { return undefined; }
	return pkg.enabled === undefined ? { kind: 'failed' } : { kind: 'mcp', installationId: installation.installationId, serverIds };
}

/** Keep discovery inside the mounted tab so a slow or rejected read cannot remove the feature. */
export class PluginPermissions extends Disposable {
	private readonly content = this._register(new DisposableStore());

	constructor(
		private readonly panel: HTMLElement,
		private readonly setVisible: (visible: boolean) => void,
		source: PermissionSource,
		private readonly context: ExtensionFeatureContext,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@IMcpServerStatusService private readonly mcp: IMcpServerStatusService,
	) {
		super();
		if (source.kind === 'mcp') {
			this.render({ kind: 'loading' });
			void this.readMcp(source).then(state => this.render(state), () => this.render({ kind: 'failed' }));
		} else {
			this.render(source);
		}
	}

	private async readMcp({ installationId, serverIds }: McpSource): Promise<PermissionState> {
		if (installationId !== undefined) {
			const catalog = await this.extensions.listBuiltInProviders();
			const model = installedToolModel(installationId, catalog);
			if (model) { return { kind: 'ready', model }; }
		}
		// The permission snapshot only contains live tools. A failed MCP discovery can
		// leave the same hole as a server that successfully returned no tools.
		if (this.mcp.isAvailable && !this.isDisposed && this.context.isCurrent()) {
			const runtime = await this.mcp.read();
			if (runtime.servers.some(server => serverIds.includes(server.id)
				&& (server.state.status === 'unavailable' || server.state.status === 'stale'))) {
				return { kind: 'failed' };
			}
		}
		return { kind: 'empty' };
	}

	private render(state: PermissionState): void {
		if (this.isDisposed || !this.context.isCurrent()) { return; }
		this.content.clear();
		this.panel.replaceChildren();
		this.panel.setAttribute('aria-busy', String(state.kind === 'loading'));
		if (state.kind === 'ready') {
			this.content.add(this.instantiation.createInstance(PluginToolPermissions, this.panel, state.model, state.plugin, this.context));
			return;
		}
		// An empty result normally needs no tab. Keep the user's place if they
		// opened it while discovery was still running.
		if (state.kind === 'empty' && this.panel.hidden) {
			this.setVisible(false);
			return;
		}
		const doc = this.panel.ownerDocument;
		const message = state.kind === 'loading'
			? localize({ bundle: 'ash.extensions', key: 'pluginPermissionsLoading' }, 'Loading tool permissions…')
			: state.kind === 'empty'
				? localize({ bundle: 'ash.extensions', key: 'pluginPermissionsEmpty' }, 'This plugin has no configurable tool permissions.')
				: localize({ bundle: 'ash.extensions', key: 'pluginPermissionsUnavailable' }, 'Could not load tool permissions.');
		const status = h(doc, 'div', { className: 'plugin-tool-permissions' }, h(doc, 'p', { attributes: { role: 'status' } }, message));
		this.panel.append(status);
		if (state.kind === 'failed') {
			const retry = this.content.add(new Button(status, { ...defaultButtonStyles, label: localize({ bundle: 'ash.extensions', key: 'pluginPermissionsRetry' }, 'Retry') }));
			this.content.add(retry.onDidClick(() => {
				if (!this.context.isCurrent()) { return; }
				this.panel.focus({ preventScroll: true });
				this.render({ kind: 'loading' });
				void this.context.refresh().catch(() => this.render({ kind: 'failed' }));
			}));
		}
	}
}
