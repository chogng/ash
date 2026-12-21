import { DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { KeybindingLabel } from '../../../../base/browser/ui/keybindinglabel/keybindinglabel.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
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
import { defaultButtonStyles, defaultCheckboxStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { getBotRoleMetadata } from '../../../../workbench/contrib/sessions/common/agentBot.js';
import type { Team } from '../../../../workbench/services/teams/common/team.js';
import { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';
import { addProjectBots, projectBotCandidates, type ProjectBotCandidate } from '../../projectRoster/browser/projectBots.js';
import { SymphonyProjectCommands } from './symphonyProjectCommands.js';
import { ISymphonyService } from './symphonyService.js';
import './media/symphonyEmptyView.css';

export function symphonyWelcomeHelp(): string {
	return localize('symphony.welcomeHelp', 'Name the project. Use the team from Symphony settings or choose a team or Bots for this project. Adding individual members creates a project team. Use Space to change Pin to sidebar. Press Enter in the name field to create the project.');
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
		const heading = h(document, 'header', { className: 'ash-symphony-start-heading' },
			projectIllustration(document),
			h(document, 'h1', localize('symphony.welcomeTitle', 'Create your first project')),
			h(document, 'p', localize('symphony.welcomeDescription', 'Create issues or sync them from an external source, then assign them to agents.')));
		const nameLabel = localize('symphony.projectName', 'Project name');
		const nameField = h(document, 'label', { className: 'ash-symphony-start-field' }, h(document, 'span', nameLabel));
		const name = this._register(new InputBox(nameField, {
			inputBoxStyles: defaultInputBoxStyles, presentation: 'form', placeholder: suggestion, ariaLabel: nameLabel,
		}));
		this.name = name.inputElement;
		this.name.autocomplete = 'off';
		this.name.maxLength = 200;
		form.append(heading, nameField);

		const projects = symphony.projectCatalog;
		if (projects) {
			const assignment = h(document, 'div', { className: 'ash-symphony-start-assignment' });
			const lead = this.picker(assignment, localize('symphony.leadOrTeam', 'Lead or team'));
			const members = this.picker(assignment, localize('symphony.members', 'Members'));
			for (const button of [lead, members]) {
				this._register(new DropdownMenu(button.element, token => this.botChoices(lead, members, button, token), {
					showContextMenu: delegate => this.menus.showContextMenu({
						...delegate, menuTarget: { element: button.element },
						getCheckedActionsRepresentation: () => button === lead ? 'radio' : 'checkbox',
						autoSelectFirstItem: true, menuWidth: 'content',
					}),
				}));
			}
			this.updateLabels(lead, members);
			form.append(assignment);
		}

		const controls = h(document, 'div', { className: 'ash-symphony-start-actions' });
		form.append(controls);
		const pin = this._register(new Checkbox(controls, {
			...defaultCheckboxStyles, label: localize('symphony.pinToSidebar', 'Pin to sidebar'), checked: true,
		}));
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

	private picker(container: HTMLElement, label: string): Button {
		const field = h(container.ownerDocument, 'div', { className: 'ash-symphony-start-field' }, h(container.ownerDocument, 'span', label));
		container.append(field);
		const button = this._register(new Button(field, { ...defaultButtonStyles, presentation: 'secondary', label }));
		button.element.classList.add('ash-symphony-start-choice');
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

	private async botChoices(lead: Button, members: Button, trigger: Button, token: CancellationToken): Promise<IAction[]> {
		const clearBusy = () => trigger.element.removeAttribute('aria-busy');
		const cancellation = token.onCancellationRequested(clearBusy);
		trigger.element.setAttribute('aria-busy', 'true');
		try {
			const choosingLead = trigger === lead;
			const [{ agents }] = await Promise.all([
				this.connection.session.readRoleCatalog(),
				choosingLead && this.teams.refresh().catch(error => { if (!this.isDisposed) this.notifications.error(toErrorMessage(error)); }),
			]);
			if (token.isCancellationRequested || this.isDisposed || !trigger.hasFocus()) return [];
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
				return [];
			}
			const teams: IAction[] = choosingLead ? this.teams.teams.get().filter(team => team.status === 'active').map(team => ({
				id: team.teamId, label: team.name, tooltip: team.description, enabled: true, checked: this.issueTeam?.teamId === team.teamId,
				run: () => {
					this.issueTeam = { teamId: team.teamId, name: team.name };
					this.updateLabels(lead, members);
				},
			})) : [];
			return Separator.join(choices, teams);
		} catch (error) {
			if (!this.isDisposed) this.notifications.error(toErrorMessage(error));
			return [];
		} finally {
			cancellation.dispose();
			if (!token.isCancellationRequested) clearBusy();
		}
	}

}

/** A folder of issue sheets against a musical staff. Palette follows the active editor. */
function projectIllustration(document: Document): HTMLElement {
	const scene = h(document, 'div', { className: 'ash-symphony-overture', attributes: { 'aria-hidden': 'true' } });
	const id = generateUuid();
	const graphic = svg(document, 'svg', { attributes: { viewBox: '0 0 336 128', fill: 'none', focusable: 'false' } });
	const defs = svg(document, 'defs');
	graphic.append(defs);
	const paint = (name: string, colors: string[], horizontal = false) => {
		const gradient = svg(document, 'linearGradient', { attributes: { id: id + name, x2: horizontal ? '100%' : '22%', y2: horizontal ? '0%' : '100%' } });
		colors.forEach((color, index) => gradient.append(svg(document, 'stop', {
			attributes: {
				offset: String(index / (colors.length - 1)), 'stop-color': color,
			}
		})));
		defs.append(gradient);
		return 'url(#' + id + name + ')';
	};
	const ink = 'currentColor';
	const paper = 'var(--ash-editor-background)';
	const edge = 'color-mix(in srgb, currentColor 18%, var(--ash-editor-background))';
	const mint = 'color-mix(in srgb, var(--ash-charts-green) 58%, var(--ash-editor-background))';
	const gold = 'color-mix(in srgb, var(--ash-charts-orange) 65%, var(--ash-charts-yellow))';
	const coverPaint = paint('cover', [
		'color-mix(in srgb, var(--ash-charts-green) 38%, var(--ash-editor-background))',
		mint, `color-mix(in srgb, ${mint} 76%, currentColor)`,
	]);
	const path = (d: string, fill: string, style: Record<string, string> = {}) => svg(document, 'path', { attributes: { d, fill, ...style } });
	const staff = paint('staff', ['transparent', mint, mint, mint, 'transparent'], true);
	for (let line = 0; line < 5; line++) {
		graphic.append(path('M0 48 C55 98 99 31 164 56 S246 103 336 39', 'none',
			{ stroke: staff, opacity: '.45', transform: 'translate(0 ' + line * 5 + ')' }));
	}
	const note = (transform: string) => path('M0 0v-18c3 3 9 4 8 10-1-3-4-4-6-4V1C2 7-9 9-9 4c0-3 5-6 9-4Z', ink, { transform });
	const sparkle = (transform: string) => path('M0-9Q1-1 7 0Q1 1 0 9Q-1 1-7 0Q-1-1 0-9Z', gold, { transform });
	graphic.append(
		note('translate(73 71) rotate(-12) scale(.75)'), note('translate(265 68) rotate(13) scale(.94)'),
		sparkle('translate(95 35)'), sparkle('translate(239 93) scale(.72)'), sparkle('translate(284 37) scale(.54)'),
		svg(document, 'ellipse', { attributes: { cx: '169', cy: '113', rx: '69', ry: '4', fill: ink, opacity: '.09' } }),
	);
	const folder = svg(document, 'g', { attributes: { transform: 'rotate(-5 168 69)' } });
	const sheet = paint('paper', [paper, edge]);
	folder.append(
		path('M115 42Q115 34 123 34H149Q153 34 156 38L161 44H216Q223 44 223 51V104Q223 111 216 111H122Q115 111 115 104Z', ink),
		path('M135 30H211Q217 30 217 36V87H129V36Q129 30 135 30Z', gold, { transform: 'rotate(12 173 58)' }),
		path('M127 33Q127 28 132 28H200Q205 28 205 33V93H127Z', sheet, { transform: 'rotate(-9 166 60)', stroke: edge }),
	);
	const issue = svg(document, 'g', { attributes: { transform: 'rotate(12 173 58)' } });
	issue.append(
		path('M132 25Q132 19 138 19H202Q208 19 208 25V88H132Z', sheet, { stroke: edge }),
		path('M142 32l2 2 4-5m-6 13 2 2 4-5', 'none', { stroke: ink, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-width': '2' }),
		path('M154 32h39m-39 10h26', 'none', { stroke: ink, opacity: '.34', 'stroke-width': '3', 'stroke-linecap': 'round' }),
	);
	const cover = 'M108 62Q107 55 115 55H155Q159 55 162 52L167 48Q170 46 174 46H223Q231 46 230 54L224 104Q223 112 215 112H123Q116 112 115 105Z';
	folder.append(issue, path(cover, ink, { transform: 'translate(0 -2)', opacity: '.15' }),
		path(cover, coverPaint,
			{ stroke: ink, 'stroke-opacity': '.24' }),
		path('M110 62Q109 57 116 57H155Q160 57 164 53L168 50Q170 48 175 48H223Q228 48 228 53', 'none',
			{ stroke: paper, 'stroke-width': '1.5', opacity: '.55' }));
	graphic.append(folder);
	scene.append(graphic);
	appendIcon(Lxicon.ashMark, scene);
	return scene;
}
