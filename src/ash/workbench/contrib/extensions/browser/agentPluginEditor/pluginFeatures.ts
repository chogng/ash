import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ExtensionUiTarget } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { ExtensionsInputSource } from '../../common/extensionsInput.js';
import { describePluginPermission } from '../agentPluginActions.js';
import { extensionFeaturesRegistry } from '../extensionFeatures.js';
import { describeExtensionCapabilities } from '../extensionPackageActions.js';
import { builtInSkillOwner, localSkillOwner, PluginSkills, registrySkillOwner } from './pluginSkills.js';
import { PluginToolPermissions } from './pluginToolPermissions.js';
import { PluginConnections } from './pluginConnections.js';

export function registerPluginFeatures(): void {
	extensionFeaturesRegistry.register({
		id: 'features',
		async resolve(pkg, _input, context, service) {
			if (pkg.source === ExtensionsInputSource.Local) { return undefined; }
			const label = localize({ bundle: 'ash.extensions', key: 'detailFeatures' }, 'Features');
			let text: string | undefined;
			if (pkg.source === ExtensionsInputSource.Registry) {
				text = pkg.details ? describeExtensionCapabilities(pkg.details) : pkg.installation?.capabilities.map(capability => `${capability.kind}: ${capability.id}`).join('\n');
			} else {
				const capabilities = [...pkg.capabilities];
				if (!pkg.backend && pkg.enabled && pkg.plugin?.tools.size && context.target === ExtensionUiTarget.IDE) {
					const tools = service.invokeFunction(accessor => accessor.get(ILanguageModelToolsService));
					if (tools.isAvailable) {
						await tools.refresh();
						if (!context.isCurrent()) { return undefined; }
						for (const tool of tools.getAllToolsIncludingDisabled()) {
							const info = pkg.plugin.tools.get(tool.id);
							if (info && tool.source === 'host' && tool.exposure !== 'hidden') {
								capabilities.push(`${info.label} · ${tool.id}\n${info.description}`);
							}
						}
					}
				}
				text = capabilities.join('\n');
			}
			const heading = context.target === ExtensionUiTarget.IDE ? localize({ bundle: 'ash.extensions', key: 'capabilities' }, 'Capabilities') : undefined;
			return text ? { tab: { label, content: { kind: 'text', heading, text } } } : undefined;
		},
	});
	extensionFeaturesRegistry.register({
		id: 'permissions',
		resolve(pkg, _input, context, service) {
			const label = localize({ bundle: 'ash.extensions', key: 'pluginPermissionsHeading' }, 'Permissions');
			if (pkg.source === ExtensionsInputSource.Local) {
				const text = [
					localize({ bundle: 'ash.extensions', key: 'localExtensionDigest' }, 'Package digest: {0}', pkg.plugin.digest),
					...pkg.plugin.permissions.map(describePluginPermission),
				].join('\n\n');
				return { tab: { label, content: { kind: 'text', heading: label, text } } };
			}
			if (pkg.source !== ExtensionsInputSource.BuiltIn || !pkg.plugin || !pkg.backend?.provider.tools?.length || context.target !== ExtensionUiTarget.Agents) { return undefined; }
			const { plugin, backend: { provider, catalog } } = pkg;
			return {
				tab: {
					label, wide: true, content: {
						kind: 'widget', mount: container => service.createInstance(PluginToolPermissions, container, provider.id, catalog, plugin),
					}
				}
			};
		},
	});
	extensionFeaturesRegistry.register({
		id: 'skills',
		resolve(pkg, input, context, service) {
			const owner = pkg.source === ExtensionsInputSource.BuiltIn ? builtInSkillOwner(pkg.plugin)
				: pkg.source === ExtensionsInputSource.Local ? localSkillOwner(pkg.plugin)
					: (pkg.details?.packageType ?? input.summary.packageType) === 'skill' ? undefined : registrySkillOwner(pkg.installation);
			if (!owner) { return undefined; }
			return {
				tab: {
					label: localize({ bundle: 'ash.extensions', key: 'filterSkills' }, 'Skills'), wide: true,
					content: {
						kind: 'widget', initiallyHidden: true,
						mount: (container, visible) => {
							const skills = service.createInstance(PluginSkills, container, owner, context.sessionId, context.open, visible);
							void skills.refresh();
							return toDisposable(() => skills.dispose());
						},
					},
				}
			};
		},
	});
	extensionFeaturesRegistry.register({
		id: 'connectors',
		resolve(pkg, input, context, service) {
			if (context.target !== ExtensionUiTarget.Agents || pkg.source === ExtensionsInputSource.Local) { return undefined; }
			return service.createInstance(PluginConnections).resolve(pkg, input, context);
		},
	});
}
