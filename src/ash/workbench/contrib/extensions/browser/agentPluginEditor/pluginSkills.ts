import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IPromptsService } from '../../../chat/common/promptSyntax/service/promptsService.js';
import { ExtensionsCapabilityInput } from '../../common/extensionsInput.js';
import { belongsToPlugin, type PluginSkillOwner } from '../../common/skillResources.js';
import { getSkillSummary } from '../extensionsActions.js';
import { ashSkillVerification } from '../extensionReleaseFacts.js';
import { CustomizationListWidget } from '../customizationListWidget.js';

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
		const skills = snapshot?.catalog.skills.filter(skill => belongsToPlugin(this.owner, skill)) ?? [];
		if (!skills.length) {
			this.list.clear();
			this.onVisibilityChange(false);
			return;
		}
		const list = this.list.value ??= new CustomizationListWidget(this.panel, this.contextMenus);
		list.setItems(skills.map(skill => ({
			id: JSON.stringify(skill.id),
			verified: ashSkillVerification(skill),
			icon: Lxicon.skill, name: skill.name, description: getSkillSummary(skill),
			open: () => {
				const input = new ExtensionsCapabilityInput({ kind: 'skill', ...skill.id, sessionId: this.sessionId });
				void this.open(input).catch(error => this.notifications.error(error));
			},
		})));
		this.onVisibilityChange(true);
	}
}
