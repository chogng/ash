import { Disposable } from '../../../../../base/common/lifecycle.js';
import type { ExtensionsBuiltInProvider, ExtensionsBuiltInProviders } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { localize } from '../../../../../nls.js';
import { extensionUiTargetsLabel } from '../../../../../platform/extensionManagement/common/extensionNls.js';
import type { PluginPackageView } from '../../../../../platform/extensionManagement/common/pluginManagementService.js';
import { describePluginPermission } from '../agentPluginActions.js';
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
			this._register(instantiation.createInstance(GitHubPluginConnector, panels.overview, plugin.connector, provider.enabled));
		}
		if (provider.tools?.length) {
			this.permissions = this._register(instantiation.createInstance(PluginToolPermissions, panels.permissions, provider.id, catalog, plugin));
		}
	}
}

/** Projects the exact local package into the shared Extensions details pane. */
export function getAgentPluginEditorDetails(plugin: PluginPackageView) {
	const info = [{
		label: localize({ bundle: 'ash.extensions', key: 'detailInstallation' }, 'Installation'), rows: [
			{ label: localize({ bundle: 'ash.extensions', key: 'detailIdentifier' }, 'Identifier'), value: plugin.id },
			{ label: localize({ bundle: 'ash.extensions', key: 'detailVersion' }, 'Version'), value: plugin.version },
			{ editorOnly: true, label: localize({ bundle: 'ash.extensions', key: 'uiTargetsHeading' }, 'Applicable windows'), value: extensionUiTargetsLabel(plugin.uiTargets) },
			{ editorOnly: true, label: localize({ bundle: 'ash.extensions', key: 'detailSource' }, 'Source'), value: localize({ bundle: 'ash.extensions', key: 'localPlugin' }, 'Local plugin') },
			{ label: localize({ bundle: 'ash.extensions', key: 'detailDigest' }, 'Package digest'), value: plugin.digest },
		]
	}];
	const permissions = [localize({ bundle: 'ash.extensions', key: 'localExtensionDigest' }, 'Package digest: {0}', plugin.digest), ...plugin.permissions.map(describePluginPermission)].join('\n\n');
	return { info, permissions };
}
