import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { CustomizationMarketplaceMediaType, ICustomizationMarketplaceService } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IPromptsService } from '../../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { getSkillSummary } from '../../../../workbench/contrib/extensions/browser/extensionsActions.js';
import { ashSkillVerification } from '../../../../workbench/contrib/extensions/browser/extensionReleaseFacts.js';
import { ExtensionsCapabilityInput } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';
import { getStandaloneSkillResources } from '../../../../workbench/contrib/extensions/common/skillResources.js';
import type { CustomizeImporter } from './customizeImport.js';
import { readMarketplace } from './customizeMarketplace.js';
import { pluginsSection } from './customizePluginsSection.js';
import type { CustomizeAddAction, CustomizeCatalog, CustomizeDiscoveryQuery, CustomizeSection, CustomizeSectionContribution, CustomizeSectionHost } from './customizeSectionRegistry.js';
import { CustomizeSkillActions } from './customizeSkillActions.js';

export const skillsSection: CustomizeSectionContribution = {
	id: 'skills',
	get label() { return localize('customize.skills', 'Skills'); },
	icon: Lxicon.skillLarge,
	get title() { return localize('customize.skillsTitle', 'Give Ash new ways to work'); },
	get description() { return localize('customize.skillsDescription', 'Discover reusable instructions for writing, research, coding and everyday work.'); },
	cacheDiscovery: true,
	sessionScoped: true,
	supportsSourceFilter: true,
	create: (service, host) => service.createInstance(CustomizeSkillsSection, host),
};

class CustomizeSkillsSection extends Disposable implements CustomizeSection {
	private readonly actions: CustomizeSkillActions;

	constructor(
		private readonly host: CustomizeSectionHost,
		@IPromptsService private readonly prompts: IPromptsService,
		@ICustomizationMarketplaceService private readonly marketplace: ICustomizationMarketplaceService,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this.actions = this._register(instantiationService.createInstance(CustomizeSkillActions));
		this._register(prompts.onDidChangeSkills(host.refresh));
	}

	public async readInstalled(sessionId: string | undefined): Promise<CustomizeCatalog> {
		const [snapshot, plugins] = await Promise.all([
			this.prompts.readSkillManagement(sessionId),
			this.host.readInstalled(pluginsSection),
		]);
		const owners = plugins.items.flatMap(item => item.skillOwners ?? []);
		const resources = getStandaloneSkillResources(snapshot.catalog.skills, owners);
		return {
			hiddenRegistryIds: snapshot.hiddenRegistryIds,
			items: resources.map(({ skill, registryId }) => ({
				id: JSON.stringify(skill.id),
				registryIds: registryId ? [registryId] : undefined,
				name: skill.id.name,
				firstInstalledAt: skill.firstInstalledAt,
				verified: ashSkillVerification(skill),
				description: getSkillSummary(skill),
				getInput: () => new ExtensionsCapabilityInput({
					kind: 'skill', source: skill.id.source, name: skill.id.name, sessionId,
				}),
			})),
			note: snapshot.diagnostics.map(diagnostic => diagnostic.message).join('\n'),
		};
	}

	public readDiscover(query: CustomizeDiscoveryQuery): Promise<CustomizeCatalog> {
		return readMarketplace(this.marketplace, this.extensions, CustomizationMarketplaceMediaType.Skill, query, this.host.readInstalled(skillsSection));
	}

	public get importer(): CustomizeImporter {
		return {
			kind: 'skill',
			enabled: this.actions.isAvailable,
			importFiles: async (files, signal) => {
				if (await this.actions.uploadFiles(files, signal) && !signal.aborted) {
					this.host.showInstalled();
				}
			},
		};
	}

	public getAddActions(): readonly CustomizeAddAction[] {
		return [
			{
				id: 'createSkill', label: localize('customize.createSkill', 'Create a skill'), icon: Lxicon.edit, group: 'create',
				enabled: this.actions.isAvailable,
				run: async () => {
					if (await this.actions.create()) {
						this.host.showInstalled();
					}
				},
			},
			{
				id: 'createWithAsh', label: localize('customize.createWithAsh', 'Create with Ash'), icon: Lxicon.chat, group: 'create',
				run: () => this.actions.createWithAsh(),
			},
		];
	}
}
