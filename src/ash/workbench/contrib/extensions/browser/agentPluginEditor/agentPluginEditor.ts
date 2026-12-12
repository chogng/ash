import { Disposable } from '../../../../../base/common/lifecycle.js';
import type { ExtensionsBuiltInProvider, ExtensionsBuiltInProviders } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import type { BuiltInAgentPlugin } from './agentPluginItems.js';
import { GitHubPluginConnector } from './gitHubPluginConnector.js';
import { PluginToolPermissions } from './pluginToolPermissions.js';

/** The manifest describes presentation. Only the selected provider supplies executable tools. */
export class BuiltInPluginPanels extends Disposable {
	readonly permissions?: PluginToolPermissions;

	constructor(
		panels: { overview: HTMLElement; permissions: HTMLElement; },
		plugin: BuiltInAgentPlugin,
		provider: ExtensionsBuiltInProvider,
		catalog: ExtensionsBuiltInProviders,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		if (plugin.connector?.accountProvider === 'github') {
			this._register(instantiation.createInstance(GitHubPluginConnector, panels.overview, plugin.connector, provider));
		}
		if (provider.tools?.length) {
			this.permissions = this._register(instantiation.createInstance(PluginToolPermissions, panels.permissions, provider.id, catalog, plugin));
		}
	}
}
