import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import type { SkillIdentity } from '../../../../../platform/agentHost/common/appServerApi.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import type { ExtensionsInstalledPackage } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { PluginPackageView } from '../../../../../platform/extensionManagement/common/pluginManagementService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IPromptsService } from '../../../chat/common/promptSyntax/service/promptsService.js';
import { ExtensionsCapabilityInput, ExtensionsInputSource } from '../../common/extensionsInput.js';
import { getSkillSummary } from '../extensionsActions.js';
import { CustomizationListWidget } from '../customizationListWidget.js';
import type { BuiltInAgentPlugin } from './agentPluginItems.js';

export type PluginSkillOwner =
	| { source: ExtensionsInputSource.BuiltIn; names: readonly string[]; }
	| { source: ExtensionsInputSource.Local; id: string; }
	| { source: ExtensionsInputSource.Registry; id: string; names: readonly string[]; };

export function builtInSkillOwner(plugin: BuiltInAgentPlugin | undefined): PluginSkillOwner | undefined {
	return plugin?.skills.length ? { source: ExtensionsInputSource.BuiltIn, names: plugin.skills } : undefined;
}

export function localSkillOwner(plugin: PluginPackageView): PluginSkillOwner | undefined {
	return plugin.effective ? { source: ExtensionsInputSource.Local, id: plugin.id } : undefined;
}

export function registrySkillOwner(installation: ExtensionsInstalledPackage | undefined): PluginSkillOwner | undefined {
	if (installation?.state !== 'installed') { return undefined; }
	const names = installation.capabilities.filter(capability => capability.kind === 'skill').map(capability => capability.id);
	return names.length ? { source: ExtensionsInputSource.Registry, id: installation.package.id, names } : undefined;
}

/** Local and registry identities follow PluginSkillRoot::source_id. Built-ins share a release source. */
export function belongsToPlugin(owner: PluginSkillOwner, skill: SkillIdentity): boolean {
	if (owner.source !== ExtensionsInputSource.Local && !owner.names.includes(skill.name)) { return false; }
	switch (owner.source) {
		case ExtensionsInputSource.BuiltIn: return skill.source === 'builtin:skill-source:ash-release';
		case ExtensionsInputSource.Local: return skill.source === `plugin-${owner.id}:skill-source:${skill.name}`;
		case ExtensionsInputSource.Registry: return skill.source === `extension_packages-${owner.id}:skill-source:${skill.name}`;
	}
}

/** Render the session's managed skills, including disabled ones, without disturbing other plugin panels. */
export class PluginSkills extends Disposable {
	private readonly list = this._register(new MutableDisposable<CustomizationListWidget>());
	private generation = 0;

	constructor(
		private readonly panel: HTMLElement,
		private readonly owner: PluginSkillOwner,
		private readonly sessionId: string | undefined,
		private readonly open: (input: ExtensionsCapabilityInput) => Promise<void>,
		private readonly onVisibilityChange: (visible: boolean) => void,
		@IPromptsService private readonly prompts: IPromptsService,
		@INotificationService private readonly notifications: INotificationService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
	) {
		super();
		this._register(prompts.onDidChangeSkills(() => void this.refresh()));
	}

	async refresh(): Promise<void> {
		const generation = ++this.generation;
		const snapshot = await this.prompts.readSkillManagement(this.sessionId).catch(() => undefined);
		if (this.isDisposed || generation !== this.generation) { return; }
		const skills = snapshot?.catalog.skills.filter(skill => belongsToPlugin(this.owner, skill.id)) ?? [];
		if (!skills.length) {
			this.list.clear();
			this.onVisibilityChange(false);
			return;
		}
		const list = this.list.value ??= new CustomizationListWidget(this.panel, this.contextMenus);
		list.setItems(skills.map(skill => ({
			id: JSON.stringify(skill.id),
			icon: Lxicon.skill, name: skill.name, description: getSkillSummary(skill),
			metadata: skill.enabled
				? localize({ bundle: 'ash.extensions', key: 'enabledState' }, 'Enabled')
				: localize({ bundle: 'ash.extensions', key: 'disabledState' }, 'Disabled'),
			open: () => {
				const input = new ExtensionsCapabilityInput({ kind: 'skill', ...skill.id, sessionId: this.sessionId });
				void this.open(input).catch(error => this.notifications.error(error));
			},
		})));
		this.onVisibilityChange(true);
	}
}
