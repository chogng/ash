import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { getBotRoleMetadata } from '../../../../workbench/contrib/sessions/common/agentBot.js';
import type { Team } from '../../../../workbench/services/teams/common/team.js';
import { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';
import { addProjectBots, projectBotCandidates, type ProjectBotCandidate } from '../../projectRoster/browser/projectBots.js';
import { ISymphonyService } from './symphonyService.js';

export class SymphonyProjectAssignment extends Disposable {
	private readonly members = new Map<string, ProjectBotCandidate>();
	private issueTeam: Pick<Team, 'teamId' | 'name'> | undefined;
	private coordinator: ProjectBotCandidate | undefined;
	private readonly ash = getBotRoleMetadata({ type: 'default' }).handle;

	constructor(
		container: HTMLElement,
		@ISymphonyService private readonly symphony: ISymphonyService,
		@ITeamsManagementService private readonly teams: ITeamsManagementService,
		@IAgentConnection private readonly connection: IAgentConnection,
		@IContextMenuService private readonly menus: IContextMenuService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		const lead = this.picker(container, localize('symphony.leadOrTeam', 'Lead or team'));
		const members = this.picker(container, localize('symphony.members', 'Members'));
		for (const button of [lead, members]) {
			this._register(button.onDidClick(() => void this.pickBots(lead, members, button)));
		}
		this.updateLabels(lead, members);
	}

	get teamId(): string | undefined { return this.issueTeam?.teamId; }
	get dirty(): boolean { return !!this.issueTeam || !!this.coordinator || !!this.members.size; }

	async addBots(projectId: string): Promise<void> {
		const projects = this.symphony.projectCatalog;
		if (!projects || this.issueTeam) return;
		try {
			await addProjectBots(projects, this.teams, projectId, [...this.members.values()], this.coordinator);
		} catch (error) {
			// Creation already committed. Keep the project and report partial setup separately.
			this.notifications.error(localize('symphony.botSetupFailed', 'Project created. Could not finish setting up its Bots. {0}', toErrorMessage(error)));
		}
	}

	private picker(container: HTMLElement, label: string): Button {
		const field = h(container.ownerDocument, 'div', { className: 'ash-symphony-field' }, h(container.ownerDocument, 'span', label));
		container.append(field);
		const button = this._register(new Button(field, { ...defaultButtonStyles, presentation: 'secondary', label }));
		button.element.classList.add('ash-symphony-assignment-choice');
		button.element.setAttribute('aria-haspopup', 'menu');
		appendIcon(Lxicon.chevronDown, button.element);
		return button;
	}

	private get defaultLead(): string {
		return this.members.size ? this.ash : localize('symphony.followSettings', 'Use Symphony settings');
	}

	private updateLabels(lead: Button, members: Button): void {
		// A saved team supplies its own roster. Keep the individual picks for switching back.
		members.element.parentElement!.hidden = !!this.issueTeam;
		lead.label = this.issueTeam?.name ?? this.coordinator?.name ?? this.defaultLead;
		lead.icon = this.issueTeam || this.coordinator ? Lxicon.bot : Lxicon.ashMark;
		const selected = [...this.members.values()].map(bot => bot.name).join(', ');
		members.label = selected || localize('symphony.addMembers', 'Add members');
		members.icon = selected ? Lxicon.bot : Lxicon.add;
		members.element.classList.toggle('unselected', !selected);
		for (const [button, label] of [
			[lead, this.issueTeam ? localize('symphony.chosenTeam', 'Issue team, {0}', lead.label)
				: this.coordinator || this.members.size ? localize('symphony.defaultBot', 'Default Bot, {0}', lead.label) : lead.label],
			[members, localize('symphony.projectMembers', 'Project members, {0}', members.label)],
		] as const) {
			button.element.setAttribute('aria-label', label);
			button.setTitle(label);
		}
	}

	private async pickBots(lead: Button, members: Button, trigger: Button): Promise<void> {
		if (trigger.element.hasAttribute('aria-busy')) return;
		trigger.element.setAttribute('aria-busy', 'true');
		try {
			const choosingLead = trigger === lead;
			const [{ agents }] = await Promise.all([
				this.connection.session.readRoleCatalog(),
				choosingLead && this.teams.refresh().catch(error => { if (!this.isDisposed) this.notifications.error(toErrorMessage(error)); }),
			]);
			if (this.isDisposed || !trigger.hasFocus()) return;
			const bots = projectBotCandidates(agents);
			const choices: IAction[] = [];
			if (choosingLead) {
				choices.push({
					id: 'default', label: this.defaultLead, tooltip: '', checked: !this.issueTeam && !this.coordinator, enabled: true,
					run: () => { this.issueTeam = undefined; this.coordinator = undefined; this.updateLabels(lead, members); },
				});
			}
			for (const bot of bots) {
				if (choosingLead ? !bot.canBeDefault : this.coordinator?.handle === bot.handle) continue;
				choices.push({
					id: bot.handle, label: bot.name, tooltip: bot.description, enabled: true,
					checked: choosingLead ? !this.issueTeam && this.coordinator?.handle === bot.handle : this.members.has(bot.handle),
					run: () => {
						if (choosingLead) {
							this.issueTeam = undefined;
							this.coordinator = bot;
							this.members.delete(bot.handle);
						} else if (!this.members.delete(bot.handle)) {
							this.members.set(bot.handle, bot);
						}
						this.updateLabels(lead, members);
					},
				});
			}
			if (!choices.length) {
				this.notifications.info(localize('symphony.noMembers', 'No other Bots are available for this project.'));
				return;
			}
			const teams: IAction[] = choosingLead ? this.teams.teams.get().filter(team => team.status === 'active').map(team => ({
				id: team.teamId, label: team.name, tooltip: team.description, enabled: true, checked: this.issueTeam?.teamId === team.teamId,
				run: () => {
					this.issueTeam = { teamId: team.teamId, name: team.name };
					this.updateLabels(lead, members);
				},
			})) : [];
			this.showMenu(trigger, Separator.join(choices, teams), choosingLead);
		} catch (error) {
			if (!this.isDisposed) this.notifications.error(toErrorMessage(error));
		} finally {
			trigger.element.removeAttribute('aria-busy');
		}
	}

	private showMenu(trigger: Button, actions: readonly IAction[], radio: boolean): void {
		this.menus.showContextMenu({
			getAnchor: () => trigger.element, getActions: () => actions,
			menuTarget: { element: trigger.element, getExpandedTrigger: () => trigger.element },
			getCheckedActionsRepresentation: () => radio ? 'radio' : 'checkbox',
			autoSelectFirstItem: true, menuWidth: 'content',
		});
	}
}
