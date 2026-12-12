import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { KeybindingLabel } from '../../../../base/browser/ui/keybindinglabel/keybindinglabel.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Keybinding, logicalKey, resolveKeybinding, ResolvedKeybinding } from '../../../../base/common/keybindings.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { SymphonyProjectRecord } from '../../../../platform/symphony/common/symphonyService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { getBotRoleMetadata } from '../../../../workbench/contrib/sessions/common/agentBot.js';
import type { Team } from '../../../../workbench/services/teams/common/team.js';
import { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';
import { addProjectBots, projectBotCandidates, type ProjectBotCandidate } from '../../projectRoster/browser/projectBots.js';
import { SymphonyProjectCommands } from './symphonyProjectCommands.js';
import { ISymphonyService } from './symphonyService.js';
import './media/symphonyEmptyView.css';

export function symphonyWelcomeHelp(): string {
	return localize('symphony.welcomeHelp', 'Name the first project, choose a Bot or team from the default Bot menu, and toggle Pin. Press Enter in the name field to create the project.');
}

/** Owns only the first-project draft. A scheduler refresh must not recreate the form. */
export class SymphonyEmptyView extends Disposable {
	private readonly name: HTMLInputElement;
	private readonly members = new Map<string, ProjectBotCandidate>();
	private issueTeam: Pick<Team, 'teamId' | 'name'> | undefined;
	private coordinator: ProjectBotCandidate | undefined;
	private readonly ash = getBotRoleMetadata({ type: 'default' }).handle;
	private readonly projectId = generateUuid();

	constructor(
		container: HTMLElement, projectCreated: () => void,
		@ISymphonyService symphony: ISymphonyService,
		@ICommandService commands: ICommandService,
		@ITeamsManagementService private readonly teams: ITeamsManagementService,
		@IAgentConnection private readonly connection: IAgentConnection,
		@IContextMenuService private readonly menus: IContextMenuService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		const document = container.ownerDocument;
		const scroll = this._register(new ScrollableElement(container, { direction: 'vertical', tabIndex: -1, scrollbarTabStop: false }));
		scroll.element.classList.add('ash-symphony-welcome');
		scroll.contentElement.classList.add('ash-symphony-welcome-content');
		const form = h(document, 'form', { className: 'ash-symphony-start', attributes: { 'aria-label': localize('symphony.newProject', 'New project') } });
		scroll.contentElement.append(form);
		const suggestion = localize('symphony.firstProject', 'Our first project');
		this.name = h(document, 'input', {
			className: 'ash-symphony-project-name',
			attributes: { 'aria-label': localize('symphony.projectName', 'Project name') },
			properties: { type: 'text', maxLength: 200, placeholder: suggestion, autocomplete: 'off' },
		});
		const title = h(document, 'h1', { className: 'ash-symphony-start-line' });
		appendLine(title, localize('symphony.startWith', 'Start with {0}.'), this.name);
		form.append(projectCard(document), title);

		const projects = symphony.projectCatalog;
		if (projects) {
			const invite = h(document, 'p', { className: 'ash-symphony-start-line' });
			const lead = this.inlineButton(invite, this.ash, Lxicon.ashMark);
			const members = this.inlineButton(invite, localize('symphony.members', 'members'));
			for (const button of [lead, members]) {
				appendIcon(Lxicon.chevronDown, button.element);
				button.element.setAttribute('aria-haspopup', 'menu');
				this._register(button.onDidClick(() => void this.pickBots(lead, members, button)));
			}
			this.updateLabels(lead, members);
			form.append(invite);
		}

		const reminder = h(document, 'p', { className: 'ash-symphony-start-line' });
		const pin = this.inlineButton(reminder, localize('symphony.pin', 'Pin'));
		pin.checked = true;
		const pinIcon = appendIcon(Lxicon.pinFilled, pin.element);
		pinIcon.classList.add('ash-symphony-start-pin');
		this._register(pin.onDidClick(() => { pin.checked = !pin.checked; }));
		appendLine(reminder, localize('symphony.pinHint', '{0} the project to find it again.'), pin.element);
		form.append(reminder);

		const controls = h(document, 'div', { className: 'ash-symphony-start-actions' });
		form.append(controls);
		const label = localize('symphony.newProject', 'New project');
		const submit = this._register(new Button(controls, { ...defaultButtonStyles, type: 'submit', presentation: 'primary', label, ariaLabel: label }));
		const enter = resolveKeybinding(Keybinding.single(logicalKey('Enter')));
		this._register(new KeybindingLabel(submit.element, {
			presentation: 'keycap', keybindingLabelForeground: 'currentColor',
			keybinding: new ResolvedKeybinding(enter.chords.map(chord => ({ ...chord, label: '↵' })), enter.operatingSystem),
		}));
		this._register(addDisposableListener(form, 'submit', async event => {
			event.preventDefault();
			if (form.inert || symphony.state.get().loading) return;
			const name = this.name.value.trim() || suggestion;
			const pinned = pin.checked;
			const members = [...this.members.values()];
			const coordinator = this.coordinator;
			const issueTeamId = this.issueTeam?.teamId;
			form.inert = true;
			const project = await commands.executeCommand<SymphonyProjectRecord | undefined>(SymphonyProjectCommands.create, this.projectId, name, issueTeamId);
			if (!project) {
				form.inert = false;
				this.focus();
				return;
			}
			// Creation switches the editor to the board and disposes this view. Finish
			// the requested project edits even when the form is no longer mounted.
			if (pinned) await commands.executeCommand(SymphonyProjectCommands.pin, 'project:' + project.id);
			projectCreated();
			try {
				if (projects && !issueTeamId) await addProjectBots(projects, teams, project.id, members, coordinator);
			} catch (error) {
				notifications.error(localize('symphony.botSetupFailed', 'Project created. Could not finish setting up its Bots. {0}', toErrorMessage(error)));
			}
		}));
	}

	public focus(): void { this.name.focus({ preventScroll: true }); }

	private inlineButton(container: HTMLElement, label: string, icon?: Icon): Button {
		const button = this._register(new Button(container, { ...defaultButtonStyles, presentation: 'quiet', label, icon }));
		button.element.classList.add('ash-symphony-start-choice');
		return button;
	}

	private updateLabels(lead: Button, members: Button): void {
		const invite = lead.element.parentElement!;
		const focused = lead.hasFocus() ? lead : members.hasFocus() ? members : undefined;
		if (this.issueTeam) {
			appendLine(invite, localize('symphony.assignTeam', 'Assign issues to {0}.'), lead.element);
		} else {
			appendLine(invite, localize('symphony.invite', 'Invite {0} and {1} to bring the idea to life.'), lead.element, members.element);
		}
		focused?.focus();
		lead.label = this.issueTeam?.name ?? this.coordinator?.name ?? this.ash;
		lead.icon = this.issueTeam || this.coordinator ? Lxicon.bot : Lxicon.ashMark;
		const selected = [...this.members.values()].map(bot => bot.name).join(', ');
		members.label = selected || localize('symphony.members', 'members');
		members.element.classList.toggle('unselected', !selected);
		for (const [button, label] of [
			[lead, this.issueTeam ? localize('symphony.chosenTeam', 'Issue team, {0}', lead.label) : localize('symphony.defaultBot', 'Default Bot, {0}', lead.label)],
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
					id: 'ash', label: this.ash, tooltip: '', checked: !this.issueTeam && !this.coordinator, enabled: true,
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

// Keep the position of each inline control in the translated sentence.
function appendLine(line: HTMLElement, message: string, ...controls: HTMLElement[]): void {
	line.replaceChildren(...message.split(/(\{\d+\})/gu).map(part => /^\{\d+\}$/u.test(part) ? controls[Number(part.slice(1, -1))] : part));
}

function projectCard(document: Document): HTMLElement {
	const card = h(document, 'div', { className: 'ash-symphony-sample', attributes: { 'aria-hidden': 'true' } });
	const sheet = h(document, 'div', { className: 'ash-symphony-sample-sheet' });
	const note = h(document, 'div', { className: 'ash-symphony-sample-note' },
		localize('symphony.sampleGoal', 'All it takes is\none clear goal.'));
	const badge = h(document, 'span', { className: 'ash-symphony-sample-badge' });
	appendIcon(Lxicon.ashMark, badge);
	note.append(h(document, 'span', { className: 'ash-symphony-sample-priority' }), badge);
	sheet.append(h(document, 'span', {}, 'PRJ-001'), note);
	const clip = h(document, 'span', { className: 'ash-symphony-sample-clip' });
	appendIcon(Lxicon.paperclip, clip);
	const chick = svg(document, 'svg', { className: 'ash-symphony-sample-chick', attributes: { viewBox: '0 0 40 48' } },
		svg(document, 'path', { attributes: { d: 'M9 13Q3 5 12 7Q15 -2 19 6Q27 0 25 10C46 23 37 45 18 43Q2 49 5 34Z', stroke: 'var(--ash-editor-background)', 'stroke-width': '3' } }),
		svg(document, 'path', { attributes: { d: 'M8 17q2 4 5 2m5 0q1 4 5 2', fill: 'none', stroke: 'var(--ash-foreground)', 'stroke-linecap': 'round', 'stroke-width': '2' } }),
		svg(document, 'path', { attributes: { d: 'M9 24q5 -4 10 1t-5 4q-11 1-5-5M3 35q7-4 9 2t-8 5q-5-2-1-7', fill: 'var(--ash-charts-orange)' } }));
	card.append(chick, sheet, clip);
	return card;
}
