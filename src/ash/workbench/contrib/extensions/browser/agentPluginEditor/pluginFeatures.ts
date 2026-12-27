import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ExtensionUiTarget } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { ExtensionsInputSource } from '../../common/extensionsInput.js';
import { builtInSkillOwner, localSkillOwner, registrySkillOwner } from '../../common/skillResources.js';
import { extensionFeaturesRegistry } from '../extensionFeatures.js';
import { describeExtensionCapabilities } from '../extensionPackageActions.js';
import { PluginSkills } from './pluginSkills.js';
import { PluginConnections } from './pluginConnections.js';
import { permissionSource, PluginPermissions } from './pluginPermissions.js';

export function registerPluginFeatures(): void {
	extensionFeaturesRegistry.register({
		id: 'features',
		async resolve(pkg, _input, context, service) {
			if (pkg.source === ExtensionsInputSource.Local) { return undefined; }
			const label = localize({ bundle: 'ash.extensions', key: 'detailFeatures' }, 'Features');
			let text: string | undefined;
			if (pkg.source === ExtensionsInputSource.Registry) {
				const source = context.target === ExtensionUiTarget.Agents ? pkg.installation ?? pkg.details : pkg.details ?? pkg.installation;
				text = source && describeExtensionCapabilities(source, pkg.details);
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
		resolve(pkg, input, context, service) {
			const source = permissionSource(pkg, input.summary.packageType, context.target);
			if (!source) { return undefined; }
			const label = localize({ bundle: 'ash.extensions', key: 'pluginPermissionsHeading' }, 'Permissions');
			return {
				tab: {
					label, wide: true, content: {
						kind: 'widget', mount: (container, visible) => service.createInstance(PluginPermissions, container, visible, source, context),
					}
				}
			};
		},
	});
	extensionFeaturesRegistry.register({
		id: 'skills',
		resolve(pkg, input, context, service) {
			const owner = pkg.source === ExtensionsInputSource.BuiltIn ? builtInSkillOwner(pkg.plugin?.skills)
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
