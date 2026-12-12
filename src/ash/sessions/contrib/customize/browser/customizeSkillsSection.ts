import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { CustomizationMarketplaceMediaType, ICustomizationMarketplaceService } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IPromptsService } from '../../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { changeExtensionPackage } from '../../../../workbench/contrib/extensions/browser/extensionEditor.js';
import { getSkillSummary } from '../../../../workbench/contrib/extensions/browser/extensionsActions.js';
import { ExtensionsCapabilityInput } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';
import { renderCustomizeRow } from './customizeItems.js';
import { readMarketplace } from './customizeMarketplace.js';
import type { CustomizeAddAction, CustomizeCatalog, CustomizeDiscoveryQuery, CustomizeSection, CustomizeSectionContribution, CustomizeSectionHost } from './customizeSectionRegistry.js';
import { CustomizeSkillActions } from './customizeSkillActions.js';

export const skillsSection: CustomizeSectionContribution = {
	id: 'skills',
	label: localize('customize.skills', 'Skills'),
	icon: Lxicon.skill,
	title: localize('customize.skillsTitle', 'Give Ash new ways to work'),
	description: localize('customize.skillsDescription', 'Discover reusable instructions for writing, research, coding and everyday work.'),
	sidebarOrder: 20,
	renderInstalled: renderCustomizeRow,
	showInstalledInSidebar: true,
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
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this.actions = this._register(instantiationService.createInstance(CustomizeSkillActions, host.document));
		this._register(prompts.onDidChangeSkills(host.refresh));
	}

	public async readInstalled(sessionId: string | undefined): Promise<CustomizeCatalog> {
		const snapshot = await this.prompts.readSkillManagement(sessionId);
		return {
			cards: snapshot.catalog.skills.map(skill => ({
				id: JSON.stringify(skill.id),
				name: skill.name,
				description: getSkillSummary(skill),
				getInput: () => new ExtensionsCapabilityInput({
					kind: 'skill', source: skill.id.source, name: skill.id.name, sessionId,
				}),
			})),
			note: snapshot.diagnostics.map(diagnostic => diagnostic.message).join('\n'),
		};
	}

	public readDiscover(query: CustomizeDiscoveryQuery): Promise<CustomizeCatalog> {
		return readMarketplace(this.marketplace, this.extensions, CustomizationMarketplaceMediaType.Skill, query, async resource => {
			const details = await this.extensions.get(resource.installation.selectionId, resource.version);
			if (!this.host.isVisible()) {
				return false;
			}
			return !!await changeExtensionPackage(this.extensions, this.dialogs, this.notifications, 'install', details);
		});
	}

	public getAddActions(): readonly CustomizeAddAction[] {
		return [
			{
				id: 'uploadSkill', label: localize('customize.uploadSkill', 'Upload skill'), icon: Lxicon.exportTray,
				enabled: this.actions.isAvailable,
				run: async () => {
					if (await this.actions.upload()) {
						this.host.showInstalled();
					}
				},
			},
			{
				id: 'createSkill', label: localize('customize.createSkill', 'Create a skill'), icon: Lxicon.edit,
				enabled: this.actions.isAvailable,
				run: async () => {
					if (await this.actions.create()) {
						this.host.showInstalled();
					}
				},
			},
			{
				id: 'createWithAsh', label: localize('customize.createWithAsh', 'Create with Ash'), icon: Lxicon.chat,
				run: () => this.actions.createWithAsh(),
			},
		];
	}
}
