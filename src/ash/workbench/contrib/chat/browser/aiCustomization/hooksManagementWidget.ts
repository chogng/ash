import {
	defaultButtonStyles,
	defaultCountBadgeStyles,
	defaultInputBoxStyles,
	defaultSelectBoxStyles,
	defaultToggleStyles,
} from '../../../../../platform/theme/browser/defaultStyles.js';
import { addDisposableListener, h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { CountBadge } from '../../../../../base/browser/ui/countBadge/countBadge.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { SelectBox } from '../../../../../base/browser/ui/selectbox/selectbox.js';
import { TabList } from '../../../../../base/browser/ui/tablist/tabList.js';
import { Switch } from '../../../../../base/browser/ui/toggle/toggle.js';
import { Action } from '../../../../../base/common/actions.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { Disposable, DisposableStore, DisposableMap, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import type { Event } from '../../../../../base/common/event.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Schemas } from '../../../../../base/common/network.js';
import { extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import type { HookDeclaration, HookEvent, HookSource } from '../../../../../platform/agentHost/common/appServerApi.js';
import { AppServerRemoteError } from '../../../../../platform/agentHost/common/appServerError.js';
import { HookEvents } from '../../common/promptSyntax/hookTypes.js';
import { IPromptsService } from '../../common/promptSyntax/service/promptsService.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { ILocalizationService } from '../../../../services/localization/common/localizationService.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { IWorkingCopyService } from '../../../../services/workingCopy/common/workingCopyService.js';
import { IAppServerRemoteAgentService } from '../../../../services/remote/common/appServerRemoteAgentService.js';
import { canEditHookConfiguration, getHookConfigurationResource, openBuiltinHookConfiguration, openHookConfiguration, projectHooksResource, showConfigureHooksQuickPick, type HookConfigurationTarget, type IHookQuickPickOptions } from '../promptSyntax/hookActions.js';
import '../../../preferences/browser/media/settingsCard.css';
import './media/aiCustomizationManagement.css';

interface HookConfigurationProject {
	readonly id: string;
	readonly name: string;
	readonly folders: readonly URI[];
}

type HooksManagementOptions = IHookQuickPickOptions & (
	| { readonly embedded?: false; }
	| {
		readonly embedded: true;
		readonly projects: { readonly onDidChange: Event<void>; list(): Promise<readonly HookConfigurationProject[]>; };
		readonly session?: { readonly onDidChange: Event<void>; getId(): string | undefined; };
	}
);

interface EventRow {
	readonly domNode: HTMLElement;
	readonly summary: HTMLElement;
	readonly title: HTMLElement;
	readonly description: HTMLElement;
	readonly count?: { readonly container: HTMLElement; readonly badge: CountBadge; };
	readonly empty: HTMLElement;
	readonly hooks: HTMLElement;
	readonly action: Button;
	readonly enablement?: Switch;
}

interface HookRow {
	readonly domNode: HTMLElement;
	readonly title: HTMLElement;
	readonly fields: HTMLElement;
	readonly edit?: Button;
	readonly enablement?: Switch;
}

/** Displays Hook declarations and saves enablement through the owning configuration source. */
export class HooksManagementWidget extends Disposable {
	readonly domNode: HTMLElement;
	private readonly body: HTMLElement;
	private readonly status: HTMLElement;
	private readonly note?: HTMLElement;
	private readonly toolbar: HTMLElement;
	private readonly scope?: SelectBox;
	private readonly scopeTabs?: TabList<string>;
	private scopeId = 'user';
	private projects: readonly HookConfigurationProject[] = [];
	private readonly edit?: Button;
	private readonly ask?: Button;
	private readonly search: InputBox;
	private readonly events: HTMLElement;
	private readonly eventRows = new Map<HookEvent, EventRow>();
	private readonly hookResources = this._register(new DisposableMap<string, DisposableStore>());
	private readonly hookRows = new Map<string, HookRow>();
	private sources: readonly HookSource[] | undefined;
	private loadedSessionId: string | undefined;
	private actionPending = false;
	private readonly refreshAfterSave = this._register(new RunOnceScheduler(() => { if (this.visible) void this.refresh(); }, 100));
	private statusMessage: { readonly key: string; readonly text: string; readonly parameters?: readonly (string | number)[]; } | undefined;
	private visible = false;
	private loadVersion = 0;

	constructor(
		container: HTMLElement,
		private readonly options: HooksManagementOptions,
		@IPromptsService private readonly prompts: IPromptsService,
		@ITextFileService private readonly textFiles: ITextFileService,
		@IWorkingCopyService private readonly workingCopies: IWorkingCopyService,
		@IAppServerRemoteAgentService private readonly remote: IAppServerRemoteAgentService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IChatSessionNavigationService private readonly chats: IChatSessionNavigationService,
		@ILocalizationService private readonly localization: ILocalizationService,
		@IContextViewService private readonly contextView: IContextViewService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IAccessibleViewService private readonly accessibleView: IAccessibleViewService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		const document = container.ownerDocument;
		this.domNode = h(document, 'section');
		this.domNode.className = 'ash-ai-customization-management';
		this.domNode.classList.toggle('embedded', options.embedded === true);
		container.append(this.domNode);
		this.status = h(document, 'p');
		this.status.setAttribute('role', 'status');
		this.status.setAttribute('aria-live', 'polite');
		const toolbar = this.toolbar = h(document, options.embedded ? 'header' : 'div');
		const refreshLabel = this.label('refresh', 'Refresh');
		if (options.embedded) {
			toolbar.className = 'ash-hooks-header';
			this.body = h(document, 'div', { attributes: { id: `hooks-panel-${generateUuid()}`, role: 'tabpanel' } });
			const tabs = h(document, 'div', { className: 'ash-hooks-header-tabs' });
			toolbar.append(tabs);
			this.scopeTabs = this._register(new TabList<string>(tabs, {
				ariaLabel: this.label('scope', 'Configuration scope'),
				presentation: 'navigation',
				onActivate: id => {
					if (id === this.scopeId) { return; }
					this.scopeId = id;
					this.renderScopeTabs();
					if (this.statusMessage?.key === 'loaded' || this.statusMessage?.key === 'projectUnavailable') { this.setLoadedStatus(); }
					this.render();
				},
			}));
			this._register(options.projects.onDidChange(() => { if (this.visible) void this.refresh(); }));
			if (options.session) {
				let sessionId = this.sessionId;
				this._register(options.session.onDidChange(() => {
					if (sessionId === this.sessionId) return;
					sessionId = this.sessionId;
					this.changeSourceContext();
				}));
			}
			this.renderScopeTabs();
			const refresh = this._register(new Action('hooks.refresh', refreshLabel, '', true, () => this.refreshFromToolbar()));
			refresh.icon = Lxicon.refresh;
			refresh.tooltip = refreshLabel;
			const actions = this._register(new ActionBar(toolbar, {
				actions: [refresh],
				ariaLabel: this.label('actions', 'Hook actions'),
				actionViewItemOptions: { iconOnly: true, buttonStyles: defaultButtonStyles },
			}));
			actions.domNode.classList.add('ash-hooks-header-actions');
			this.domNode.append(toolbar, this.body);
		} else {
			this.body = this.domNode;
			toolbar.className = 'ash-hooks-toolbar';
			this.note = h(document, 'p');
			this.domNode.append(h(document, 'h2', {}, localize('hooks.managementTitle', 'Agent Customizations: Hooks')), this.note);
			this.scope = this._register(new SelectBox(toolbar, {
				options: [], presentation: 'field', contextViewProvider: this.contextView,
			}, defaultSelectBoxStyles));
			this._register(this.scope.onDidSelect(() => this.updateActions()));
			this.edit = this.button(toolbar, 'edit-scope');
			this.ask = this.button(toolbar, 'ask-scope');
			const refresh = this._register(new Button(toolbar, {
				...defaultButtonStyles,
				label: refreshLabel,
				presentation: 'secondary',
				onClick: () => { void this.refreshFromToolbar(); },
			}));
			refresh.element.dataset.hookAction = 'refresh';
			const configure = this._register(new Button(toolbar, {
				...defaultButtonStyles,
				label: localize('hooks.configureButton', 'Configure Hooks…'),
				presentation: 'secondary',
			}));
			this._register(configure.onDidClick(() => { void this.instantiation.invokeFunction(showConfigureHooksQuickPick, this.options); }));
			this.domNode.append(toolbar);
		}
		this.body.append(this.status);
		this.search = this._register(new InputBox(this.body, {
			inputBoxStyles: defaultInputBoxStyles,
			type: 'search',
			placeholder: this.label('search', 'Search events, Hooks, commands, or paths'),
			ariaLabel: this.label('search', 'Search events, Hooks, commands, or paths'),
			presentation: 'field',
		}));
		this._register(this.search.onDidChange(() => this.filter()));
		this.events = this.body;
		if (options.embedded) {
			this.events = h(document, 'div', { className: 'ash-hooks-card ash-settings-card ash-settings-item-list' });
			this.body.append(this.events);
		}
		for (const event of HookEvents) this.createEventRow(event);
		this._register(this.prompts.onDidChangeHooks(() => { if (this.visible) void this.refresh(); }));
		this._register(this.textFiles.onDidSave(event => {
			if (this.visible && this.sources?.some(source => extUri.isEqual(this.sourceResource(source), event.resource))) {
				this.refreshAfterSave.schedule();
			}
		}));
		this._register(this.workspace.onDidChangeWorkspace(() => {
			this.renderScopeTabs();
			this.changeSourceContext();
		}));
		this._register(this.remote.onDidChangeConnectionState(state => {
			this.loadVersion++;
			this.sources = undefined;
			this.render();
			if (this.visible && state === 'connected') void this.refresh();
			else this.setStatus('disconnected', 'App Server is disconnected.');
		}));
		this._register(this.remote.onDidChangeConnection(() => this.changeSourceContext()));
		this._register(toDisposable(() => { this.loadVersion++; this.toolbar.remove(); this.domNode.remove(); }));
		const contextId = `hooksManagement-${generateUuid()}`;
		for (const element of options.embedded ? [this.domNode, toolbar] : [this.domNode]) {
			this._register(this.contextKeys.createScoped(element)).createKey(contextId, true);
		}
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 105, name: `${contextId}-${type}`, when: ContextKeyExpr.has(contextId),
				getProvider: (_accessor, target) => {
					const focused = target ?? document.activeElement;
					if (!this.visible || !isHTMLElement(focused) || !(this.domNode.contains(focused) || toolbar.contains(focused))) return undefined;
					return new AccessibleContentProvider(AccessibleViewProviderId.HooksSettings, { type },
						() => type === AccessibleViewType.Help ? this.getAccessibilityHelp() : this.getAccessibleContent(),
						() => { if (focused.isConnected) focused.focus(); }, AccessibilityVerbositySettingId.HooksSettings);
				},
			}));
		}
		this.render();
	}

	public clear(): void {
		this.loadVersion++;
		this.sources = undefined;
		this.render();
	}

	public focus(): void { this.search.focus(); }

	public setControlsContainer(container: HTMLElement | undefined): void {
		const target = container ?? this.domNode;
		if (this.toolbar.parentElement !== target) {
			target.prepend(this.toolbar);
		}
	}

	public setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (visible) void this.refresh();
		else { this.loadVersion++; this.refreshAfterSave.cancel(); }
	}

	private changeSourceContext(): void {
		this.loadVersion++;
		this.sources = undefined;
		this.render();
		if (this.visible) void this.refresh();
	}

	private async refreshFromToolbar(): Promise<void> {
		if (this.visible && !this.actionPending) { await this.refresh(); }
	}

	private get sessionId(): string | undefined {
		return this.options.embedded && this.options.session
			? this.options.session.getId()
			: this.chats.getActiveConversation()?.sessionId;
	}

	private async refresh(): Promise<void> {
		const version = ++this.loadVersion;
		const sessionId = this.sessionId;
		if (sessionId !== this.loadedSessionId) this.sources = undefined;
		this.domNode.setAttribute('aria-busy', 'true');
		this.setStatus('loading', 'Loading Hooks…');
		this.render();
		try {
			const [hooks, projects] = await Promise.allSettled([
				this.prompts.getHooks(CancellationToken.None, sessionId),
				this.options.embedded ? this.options.projects.list() : Promise.resolve(undefined),
			]);
			if (version !== this.loadVersion || !this.visible || sessionId !== this.sessionId) return;
			if (projects.status === 'fulfilled' && projects.value) {
				this.projects = projects.value;
				this.renderScopeTabs();
			}
			if (hooks.status === 'rejected') throw hooks.reason;
			this.sources = hooks.value;
			this.loadedSessionId = sessionId;
			if (projects.status === 'rejected') {
				this.setStatus('projectsFailed', 'Could not load Code projects: {0}', [projects.reason instanceof Error ? projects.reason.message : String(projects.reason)]);
			} else {
				this.setLoadedStatus();
			}
			this.render();
		} catch (error) {
			if (version !== this.loadVersion || !this.visible || sessionId !== this.sessionId) return;
			this.sources = undefined;
			this.setStatus('failed', 'Could not load Hooks: {0}', [error instanceof Error ? error.message : String(error)]);
			this.render();
		} finally {
			if (version === this.loadVersion && !this.isDisposed) this.domNode.setAttribute('aria-busy', 'false');
		}
	}

	private createEventRow(event: HookEvent): EventRow {
		const document = this.domNode.ownerDocument;
		const domNode = h(document, this.options.embedded ? 'div' : 'details');
		domNode.className = 'ash-hooks-event';
		domNode.dataset.hookEvent = event;
		const summary = h(document, this.options.embedded ? 'button' : 'summary');
		const description = h(document, this.options.embedded ? 'span' : 'p', { className: 'ash-hooks-event-description' });
		const empty = h(document, 'p');
		const hooks = h(document, 'div');
		const actions = h(document, 'div');
		actions.className = 'ash-hooks-toolbar';
		let title = summary;
		let count: EventRow['count'];
		let enablement: Switch | undefined;
		const action = this.button(actions, this.options.embedded ? 'edit-event' : 'ask-event');
		action.element.dataset.hookTrigger = event;
		if (this.options.embedded) {
			title = h(document, 'span', { className: 'ash-hooks-event-title' });
			const heading = h(document, 'span', { className: 'ash-hooks-event-heading' });
			const countContainer = h(document, 'span', { className: 'ash-hooks-event-count' });
			count = {
				container: countContainer,
				badge: this._register(new CountBadge(countContainer, {
					size: 'small',
					titleFormat: this.label('configuredCount', '{0} configured Hooks'),
				}, defaultCountBadgeStyles)),
			};
			heading.append(title, countContainer);
			const label = h(document, 'span', { className: 'ash-hooks-event-label' });
			description.id = `${this.body.id}-${event}-description`;
			summary.setAttribute('type', 'button');
			summary.className = 'ash-hooks-event-disclosure';
			summary.setAttribute('aria-describedby', description.id);
			summary.setAttribute('aria-expanded', 'false');
			label.append(heading, description);
			appendIcon(Lxicon.hook, summary);
			summary.append(label);
			appendIcon(Lxicon.chevronDown, summary);
			const details = h(document, 'div', { className: 'ash-hooks-event-body' });
			details.id = `${this.body.id}-${event}-hooks`;
			details.hidden = true;
			summary.setAttribute('aria-controls', details.id);
			this._register(addDisposableListener(summary, 'click', () => {
				details.hidden = !details.hidden;
				summary.setAttribute('aria-expanded', String(!details.hidden));
			}));
			const header = h(document, 'div', { className: 'ash-hooks-event-header' });
			header.append(summary);
			const groupSwitch = this._register(new Switch(header, {
				...defaultToggleStyles,
				ariaLabel: this.label('eventEnablementSwitch', 'Enable {0} Hook group', [eventName(event)]),
			}));
			groupSwitch.element.hidden = true;
			this._register(groupSwitch.onDidChange(enabled => { void this.changeEventEnablement(event, groupSwitch, enabled); }));
			enablement = groupSwitch;
			details.append(empty, hooks, actions);
			domNode.append(header, details);
		} else {
			domNode.append(summary, description, actions, empty, hooks);
		}
		const row = { domNode, summary, title, description, count, empty, hooks, action, enablement };
		this.eventRows.set(event, row);
		this.events.append(domNode);
		return row;
	}

	private render(): void {
		if (this.statusMessage) this.status.textContent = this.label(this.statusMessage.key, this.statusMessage.text, this.statusMessage.parameters);
		const hint = this.accessibleView.getOpenAriaHint(AccessibilityVerbositySettingId.HooksSettings);
		this.domNode.setAttribute('aria-label', `${this.label('aria', 'Agent Hooks')}${hint ? ` ${hint}` : ''}`);
		if (this.note && this.scope && this.edit && this.ask) {
			this.note.textContent = this.label('note', 'Choose a scope to edit its TOML or ask Ash to configure it. Hook declarations do not grant execution permission. Save the file, then refresh to check your changes.');
			this.scope.setAriaLabel(this.label('scope', 'Configuration scope'));
			this.edit.label = this.label('edit', 'Edit TOML');
			this.ask.label = this.label('ask', 'Ask Ash to configure');
			this.scope.setOptions(this.scopeItems().map(({ id, label }) => ({ value: id, label })));
		}
		const sources = this.displayedSources();
		const countKnown = !!this.sources && (!this.selectedProject || sources.length > 0);
		const declarations = sources.flatMap(source => source.hooks.map(hook => ({ source, hook })));
		for (const { hook } of declarations) {
			if (!this.eventRows.has(hook.event)) this.createEventRow(hook.event);
		}
		const currentIds = new Set(declarations.map(({ hook }) => hook.id));
		for (const [id, row] of this.hookRows) {
			if (!currentIds.has(id)) {
				row.domNode.remove();
				this.hookRows.delete(id);
				this.hookResources.deleteAndDispose(id);
			}
		}
		for (const [event, row] of this.eventRows) {
			const matches = declarations.filter(entry => entry.hook.event === event);
			const name = eventName(event);
			const summaryLabel = countKnown
				? this.label('eventCount', '{0} · {1} configured', [name, matches.length])
				: name;
			row.title.textContent = row.count ? name : summaryLabel;
			row.description.textContent = this.label(`events.${event}`, EventDescriptions[event]);
			if (row.count) {
				row.count.container.hidden = !countKnown;
				row.count.badge.setCount(matches.length);
				row.summary.setAttribute('aria-label', summaryLabel);
			}
			if (this.options.embedded) {
				if (row.enablement) {
					this.updateEventEnablement(event, row.enablement, [...new Set(matches.map(({ source }) => source))]);
				}
			} else {
				row.action.label = this.label('ask', 'Ask Ash to configure');
			}
			row.empty.hidden = !countKnown || matches.length !== 0;
			row.domNode.hidden = !HookEvents.includes(event as typeof HookEvents[number]) && matches.length === 0;
			for (const { source, hook } of matches) {
				let hookRow = this.hookRows.get(hook.id);
				if (!hookRow) {
					hookRow = this.createHookRow(hook);
					this.hookRows.set(hook.id, hookRow);
				}
				const title = this.hookTitle(hook);
				hookRow.title.textContent = this.options.embedded ? title : `${title} · ${this.enablement(hook)}`;
				if (hookRow.enablement) {
					hookRow.enablement.setAriaLabel(this.label('enablementSwitch', 'Enable Hook {0}', [title]));
					hookRow.enablement.checked = hook.enabled;
					hookRow.enablement.enabled = !!source.setEnablement;
					this.describeSwitch(hookRow.enablement, !source.setEnablement
						? this.label('enablementUnavailable', 'This Hook configuration is read-only in the current session.')
						: source.pausedEvents.includes(event)
							? this.label('eventPaused', 'This event’s Hook group is paused.')
							: '');
				}
				hookRow.fields.replaceChildren();
				for (const [label, value] of this.fields(source, hook)) {
					const term = h(this.domNode.ownerDocument, 'dt');
					term.textContent = label;
					const detail = h(this.domNode.ownerDocument, 'dd');
					detail.textContent = value;
					hookRow.fields.append(term, detail);
				}
				if (hookRow.edit) { hookRow.edit.enabled = this.canEdit(source); }
				if (hookRow.domNode.parentElement !== row.hooks) row.hooks.append(hookRow.domNode);
			}
		}
		this.updateActions();
		this.filter();
	}

	private createHookRow(hook: HookDeclaration): HookRow {
		const { id } = hook;
		const document = this.domNode.ownerDocument;
		const domNode = h(document, this.options.embedded ? 'div' : 'details', { className: 'ash-hooks-declaration' });
		domNode.dataset.hookId = id;
		const title = h(document, this.options.embedded ? 'p' : 'summary', { className: 'ash-hooks-declaration-title' });
		const fields = h(document, 'dl');
		const resources = this.hookResources.set(id, new DisposableStore());
		if (this.options.embedded) {
			const heading = h(document, 'div', { className: 'ash-hooks-declaration-heading' });
			heading.append(title);
			const enablement = resources.add(new Switch(heading, {
				...defaultToggleStyles,
				ariaLabel: this.label('enablementSwitch', 'Enable Hook {0}', [id]),
			}));
			resources.add(enablement.onDidChange(checked => { void this.changeHookEnablement(id, enablement, checked); }));
			domNode.append(heading, fields);
			return { domNode, title, fields, enablement };
		}
		domNode.append(title, fields);
		if (hook.builtin) { return { domNode, title, fields }; }
		const actions = h(document, 'div', { className: 'ash-hooks-toolbar' });
		const edit = this.button(actions, 'edit-hook', id, resources);
		edit.label = this.label('edit', 'Edit TOML');
		const ask = this.button(actions, 'ask-hook', id, resources);
		ask.label = this.label('ask', 'Ask Ash to configure');
		domNode.append(actions);
		return { domNode, title, fields, edit };
	}

	private async changeHookEnablement(id: string, control: Switch, enabled: boolean): Promise<void> {
		const source = this.displayedSources().find(source => source.hooks.some(hook => hook.id === id));
		const hook = source?.hooks.find(hook => hook.id === id);
		if (!source?.setEnablement || !hook) return;
		control.checked = hook.enabled;
		const setEnablement = source.setEnablement;
		await this.saveEnablement(control, [source], () => setEnablement(id, enabled));
	}

	private updateEventEnablement(event: HookEvent, control: Switch, sources: readonly HookSource[]): void {
		control.element.hidden = sources.length === 0;
		if (!sources.length) return;
		control.setAriaLabel(this.label('eventEnablementSwitch', 'Enable {0} Hook group', [eventName(event)]));
		control.checked = sources.every(source => !source.pausedEvents.includes(event));
		control.enabled = sources.every(source => !!source.setEventEnablement);
		const partiallyPaused = !control.checked && sources.some(source => !source.pausedEvents.includes(event));
		const scope = this.selectedProject?.name ?? this.label('globalScope', 'Global');
		this.describeSwitch(control, !control.enabled
			? this.label('enablementUnavailable', 'This Hook configuration is read-only in the current session.')
			: partiallyPaused
				? this.label('eventPartiallyPaused', 'This event is paused in some project folders. Turn on to resume it in all listed folders.')
				: this.label('eventEnablementDescription', 'Control all {0} Hooks in {1}. Individual settings are retained.', [eventName(event), scope]));
	}

	private describeSwitch(control: Switch, description: string): void {
		control.element.title = description;
		if (description) control.input.setAttribute('aria-description', description);
		else control.input.removeAttribute('aria-description');
	}

	private async changeEventEnablement(event: HookEvent, control: Switch, enabled: boolean): Promise<void> {
		const sources = this.displayedSources().filter(source => source.hooks.some(hook => hook.event === event));
		this.updateEventEnablement(event, control, sources);
		if (!control.enabled) return;
		const changed = sources.filter(source => source.pausedEvents.includes(event) === enabled);
		await this.saveEnablement(control, changed, async () => {
			// Each folder owns its Hook file and revision. Wait for all writes before refreshing the group.
			const outcomes = await Promise.allSettled(changed.map(source => source.setEventEnablement!(event, enabled)));
			const failed = outcomes.find(outcome => outcome.status === 'rejected');
			if (failed) throw failed.reason;
		});
	}

	private async saveEnablement(control: Switch, sources: readonly HookSource[], write: () => Promise<unknown>): Promise<void> {
		const sessionId = this.sessionId;
		const scopeId = this.scopeId;
		if (this.isDisposed || !this.visible || this.loadedSessionId !== sessionId || control.busy) return;
		const dirty = sources.some(source => {
			const resource = this.sourceResource(source);
			return resource && this.workingCopies.get(resource).some(copy => copy.isDirty);
		});
		if (dirty) {
			this.setStatus('enablementDirty', 'Save or discard the changes to hooks.toml before changing a Hook.');
			return;
		}
		const document = control.input.ownerDocument;
		const hadFocus = document.activeElement === control.input;
		control.busy = true;
		try {
			await write();
			if (this.visible && !this.isDisposed) await this.refresh();
		} catch (error) {
			if (!isCancellationError(error) && this.visible && !this.isDisposed) {
				await this.refresh();
				if (this.visible && !this.isDisposed && sessionId === this.sessionId && scopeId === this.scopeId) {
					if (error instanceof AppServerRemoteError && (error.errorName === 'ConfigRevisionConflict' || error.errorName === 'FileSystemRevisionConflict')) {
						this.setStatus('enablementConflict', 'Hook configuration changed. Review the updated state before trying again.');
					} else {
						this.setStatus('enablementFailed', 'Could not save the Hook change: {0}', [error instanceof Error ? error.message : String(error)]);
					}
				}
			}
		} finally {
			if (!this.isDisposed && control.element.isConnected) {
				control.busy = false;
				if (hadFocus && document.activeElement === document.body && control.input.getClientRects().length > 0) control.focus();
			}
		}
	}

	private filter(): void {
		const terms = this.search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
		const matches = (values: readonly string[]): boolean => terms.every(term => values.join(' ').toLowerCase().includes(term));
		const sources = this.displayedSources();
		for (const [event, row] of this.eventRows) {
			const entries = sources.flatMap(source => source.hooks.filter(hook => hook.event === event).map(hook => ({ source, hook })));
			const eventMatches = matches([eventName(event), row.description.textContent ?? '']);
			let hasVisibleHook = false;
			for (const { source, hook } of entries) {
				const hookRow = this.hookRows.get(hook.id)!;
				hookRow.domNode.hidden = !eventMatches && !matches([this.hookTitle(hook), hook.id, source.configPath, hook.program, ...hook.args, ...hook.toolNames]);
				hasVisibleHook ||= !hookRow.domNode.hidden;
			}
			row.domNode.hidden = (!HookEvents.includes(event as typeof HookEvents[number]) && entries.length === 0) || (!eventMatches && !hasVisibleHook);
		}
		if (this.options.embedded) {
			this.events.hidden = ![...this.eventRows.values()].some(row => !row.domNode.hidden);
		}
	}

	private fields(source: HookSource, hook: HookDeclaration): readonly (readonly [string, string])[] {
		const state = hook.enabled && source.pausedEvents.includes(hook.event)
			? this.label('enabledInPausedGroup', 'Enabled · Group paused')
			: this.enablement(hook);
		return [
			[this.label('event', 'Event'), eventName(hook.event)],
			[this.label('state', 'State'), state],
			hook.builtin
				? [this.label('origin', 'Source'), this.label('builtIn', 'Built into Ash')]
				: [this.label('source', 'Source file'), source.configPath],
			[this.label('matcher', 'Tool names'), JSON.stringify(hook.toolNames)],
			[this.label('program', 'Program'), hook.program],
			[this.label('args', 'Arguments'), JSON.stringify(hook.args)],
		];
	}

	private hookTitle(hook: HookDeclaration): string {
		switch (hook.builtin) {
			case 'gitStatusOnSessionStart':
				return this.label('builtinGitStatus', 'Record Git status at session start');
			case 'gitWorktreeCheckOnStop':
				return this.label('builtinGitWorktreeCheck', 'Check unstaged Git changes');
			case 'gitIndexCheckOnStop':
				return this.label('builtinGitIndexCheck', 'Check staged Git changes');
			case undefined:
				return hook.id;
		}
	}

	private enablement(hook: HookDeclaration): string {
		return hook.enabled ? this.label('enabled', 'Enabled') : this.label('disabled', 'Disabled');
	}

	private button(container: HTMLElement, action: string, hookId?: string, resources: DisposableStore = this._store): Button {
		const button = resources.add(new Button(container, {
			...defaultButtonStyles,
			label: '',
			presentation: 'secondary',
		}));
		button.element.dataset.hookAction = action;
		if (hookId) button.element.dataset.hookId = hookId;
		resources.add(button.onDidClick(() => { void this.performAction(button.element); }));
		return button;
	}

	private scopeItems(): { id: string; label: string; tooltip?: string; ariaDescription?: string; }[] {
		if (this.options.embedded) {
			const globalScope = this.label('globalScopeDescription', 'Current user configuration, applies across projects');
			const projectScope = this.label('projectScopeDescription', 'Applies only to this project');
			return [
				{ id: 'user', label: this.label('globalScope', 'Global'), tooltip: globalScope, ariaDescription: globalScope },
				...this.projects.map(project => ({
					id: `project:${project.id}`,
					label: project.name,
					tooltip: [projectScope, ...project.folders.map(folder => folder.fsPath)].join('\n'),
					ariaDescription: projectScope,
				})),
			];
		}
		return [
			{ id: 'user', label: this.label('user', 'User configuration') },
			...this.workspace.getWorkspace().folders.map(folder => ({
				id: folder.id,
				label: this.label('project', 'Project: {0}', [folder.name]),
			})),
		];
	}

	private renderScopeTabs(): void {
		if (!this.scopeTabs) { return; }
		const items = this.scopeItems();
		if (!items.some(item => item.id === this.scopeId)) { this.scopeId = 'user'; }
		const panelId = this.body.id;
		this.scopeTabs.setTabs(items.map(item => ({ ...item, value: item.id, tabId: `${panelId}-${item.id}`, panelId })), this.scopeId);
		this.body.setAttribute('aria-labelledby', `${panelId}-${this.scopeId}`);
	}

	private displayedSources(): readonly HookSource[] {
		const sources = this.sources ?? [];
		if (!this.options.embedded) { return sources; }
		if (this.scopeId === 'user') { return sources.filter(source => source.namespace === 'user'); }
		const resources = this.projectConfigResources();
		return sources.filter(source => source.namespace !== 'user' && resources.some(resource => extUri.isEqual(this.sourceResource(source), resource)));
	}

	private get selectedScopeId(): string { return this.scope?.value ?? this.scopeId; }

	private get selectedProject(): HookConfigurationProject | undefined {
		return this.projects.find(project => this.scopeId === `project:${project.id}`);
	}

	private projectConfigResources(): readonly URI[] {
		return this.selectedProject?.folders.map(projectHooksResource) ?? [];
	}

	private selectedConfiguration(): HookConfigurationTarget | undefined {
		const id = this.selectedScopeId;
		if (id === 'user') { return this.sources?.find(source => source.namespace === 'user'); }
		const folder = this.workspace.getWorkspace().folders.find(folder => folder.id === id);
		if (!folder) { return undefined; }
		const path = projectHooksResource(folder.uri);
		const configPath = path.scheme === Schemas.file ? path.fsPath : path.path;
		const discovered = this.sources?.find(source => source.namespace !== 'user' && extUri.isEqual(this.sourceResource(source), path));
		return discovered ?? { configPath, namespace: undefined };
	}

	private sourceResource(source: HookConfigurationTarget): URI | undefined {
		return this.instantiation.invokeFunction(getHookConfigurationResource, source);
	}

	private editScopeTargets(): readonly HookConfigurationTarget[] {
		// The local profile resource is available even if the catalog cannot load.
		if (this.selectedScopeId === 'user') { return [this.selectedConfiguration() ?? { namespace: 'user', configPath: '' }]; }
		if (this.options.embedded) {
			const sources = this.displayedSources();
			return this.projectConfigResources().flatMap<HookConfigurationTarget>(resource => {
				const source = sources.find(source => extUri.isEqual(this.sourceResource(source), resource));
				if (source) { return [source]; }
				return this.workspace.getWorkspaceFolder(resource) ? [{ configPath: resource.fsPath, namespace: undefined }] : [];
			});
		}
		const target = this.selectedConfiguration();
		return target ? [target] : [];
	}

	private canEdit(source: HookConfigurationTarget): boolean {
		return this.instantiation.invokeFunction(canEditHookConfiguration, source);
	}

	private async pickProjectConfig(targets: readonly HookConfigurationTarget[]): Promise<HookConfigurationTarget | undefined> {
		const items = targets.map(target => ({ label: target.configPath, target }));
		using picker = this.instantiation.invokeFunction(accessor => accessor.get(IQuickInputService).createQuickPick<typeof items[number]>());
		using listeners = new DisposableStore();
		picker.items = items;
		picker.ariaLabel = picker.placeholder = this.label('selectProjectConfig', 'Select a project configuration file');
		return await new Promise(resolve => {
			listeners.add(picker.onDidAccept(() => resolve(picker.selectedItems[0]?.target)));
			listeners.add(picker.onDidHide(() => resolve(undefined)));
			picker.show();
		});
	}

	private updateActions(): void {
		const source = this.selectedConfiguration();
		const targets = this.editScopeTargets().filter(target => this.canEdit(target));
		const canEdit = targets.length > 0;
		if (this.edit && this.ask) {
			this.edit.enabled = canEdit;
			this.edit.element.title = source && !this.canEdit(source) ? this.label('editUnavailable', 'Edit this configuration on its owning host, or ask Ash to configure it.') : source?.configPath ?? '';
			this.ask.enabled = !!source;
		}
		const builtins = this.selectedScopeId === 'user' ? this.sources?.find(source => source.namespace === 'user')?.hooks.filter(hook => hook.builtin) : undefined;
		for (const [event, row] of this.eventRows) {
			const hasBuiltin = builtins?.some(hook => hook.event === event) ?? false;
			row.action.enabled = this.options.embedded ? hasBuiltin || canEdit : !!source;
			if (this.options.embedded) {
				row.action.label = hasBuiltin ? this.label('viewBuiltinConfiguration', 'View Built-in Configuration') : this.label('editButton', 'Edit Configuration');
				row.action.element.setAttribute('aria-label', hasBuiltin
					? this.label('viewBuiltinEvent', 'View {0} built-in configuration', [eventName(event)])
					: this.label('editEvent', 'Edit {0} configuration', [eventName(event)]));
			}
			row.empty.textContent = this.options.embedded && canEdit
				? this.label('emptyEdit', 'Choose Edit Configuration to add a Hook for this event.')
				: this.label('empty', 'No Hooks configured for this event.');
		}
	}

	private async performAction(button: HTMLButtonElement): Promise<void> {
		if (this.actionPending || this.isDisposed || !this.visible) return;
		if (this.sources && this.loadedSessionId !== this.sessionId) { await this.refresh(); return; }
		const version = this.loadVersion;
		const id = button.dataset.hookId;
		const hookSource = id ? this.sources?.find(source => source.hooks.some(hook => hook.id === id)) : undefined;
		const source = id ? hookSource : this.selectedConfiguration();
		this.actionPending = true;
		button.disabled = true;
		try {
			if (button.dataset.hookAction?.startsWith('ask-')) {
				if (!source) return;
				const hook = hookSource?.hooks.find(hook => hook.id === id);
				const trigger = hook?.event ?? button.dataset.hookTrigger as HookEvent | undefined;
				const event = trigger ? eventName(trigger) : this.label('custom', 'custom');
				const prompt = source.namespace
					? this.label('prompt', 'Help me configure {0} Hooks in {1}. Inspect the existing TOML and preserve other settings. Use the source namespace ({2}) for Hook IDs. Explain the trigger, command and scope, then validate the configuration. My requirement: ', [event, source.configPath, source.namespace])
					: this.label('projectPrompt', 'Help me configure {0} Hooks in {1}. Inspect the existing TOML and preserve other settings. Resolve the project directory namespace through App Server before choosing Hook IDs. Explain the trigger, command and scope, then validate the configuration. My requirement: ', [event, source.configPath]);
				await this.chats.appendToActiveDraft(prompt);
				return;
			}
			const scopeId = this.selectedScopeId;
			const event = button.dataset.hookAction === 'edit-event' ? button.dataset.hookTrigger as HookEvent : undefined;
			const global = event && scopeId === 'user' ? this.sources?.find(source => source.namespace === 'user') : undefined;
			if (global && event) {
				const builtins = global.hooks.filter(hook => hook.event === event && hook.builtin);
				if (builtins.length > 0) {
					const title = this.label('builtinConfigurationTitle', '{0} Built-in Hooks', [eventName(event)]);
					await this.instantiation.invokeFunction(openBuiltinHookConfiguration, event, title, global.pausedEvents.includes(event), builtins.map(hook => ({ hook, title: this.hookTitle(hook) })), this.options);
					return;
				}
			}
			const targets = id ? (source ? [source] : []) : this.editScopeTargets().filter(target => this.canEdit(target));
			const target = targets.length > 1 ? await this.pickProjectConfig(targets) : targets[0];
			if (!target) { return; }
			if (this.isDisposed || !this.visible || version !== this.loadVersion || scopeId !== this.selectedScopeId) { return; }
			const existing = event && this.sources?.find(source => source === target)?.hooks.find(hook => hook.event === event && !hook.builtin)?.id;
			await this.instantiation.invokeFunction(openHookConfiguration, target, this.options, existing);
		} catch (error) {
			if (!isCancellationError(error) && !this.isDisposed && version === this.loadVersion && this.visible) this.setStatus('actionFailed', 'Could not configure Hooks: {0}', [error instanceof Error ? error.message : String(error)]);
		} finally {
			this.actionPending = false;
			if (!this.isDisposed) { button.disabled = false; this.updateActions(); }
		}
	}

	private getAccessibilityHelp(): string {
		if (this.options.embedded) {
			return localize({ bundle: 'ash.settings', key: 'hooks.settingsHelp' }, 'Agent Hooks\nUse Left and Right Arrow to move between the Global and Code project tabs. Global Hooks apply across projects in the current user configuration. Project Hooks apply only to their project. Built-in Hooks appear in Global and start disabled. Press Enter or Space to show Hooks for the focused tab. Use Tab to reach Refresh, search, and event rows. Press Space on an event switch to pause or resume the group in the selected scope. Individual settings are retained. Press Enter or Space on the event’s disclosure button to show or hide its Hook declarations. Press Space on a Hook switch to change that Hook’s own setting. View Built-in Configuration opens a read-only view of the current built-in Hooks. In the local Global preview, use Edit Global hooks.toml in the editor toolbar to open the configuration file. Edit Configuration opens the selected Hook file without changing it. Search filters event names, descriptions, Hook IDs, commands, and paths. Hooks require execution permission.');
		}
		return localize({ bundle: 'ash.settings', key: 'hooks.help' }, 'Agent Hooks\nThis page shows Hook declarations and their Enabled or Disabled configuration state. Use Tab and Shift+Tab to reach search, the configuration scope, Edit TOML, Ask Ash, Refresh, Configure Hooks, and events. Press Enter or Space on an event or Hook to expand its details. Search filters event names, Hook IDs, commands, and paths. Configure Hooks selects an event, then opens an existing Hook or the configuration file for a scope. Edit TOML opens the selected configuration. Saving a listed configuration refreshes this page when it is visible; Refresh reloads declarations manually. Search and expanded details are preserved for declarations with the same ID. Ask Ash appends a configuration request to the current chat draft without sending it. Configured Hooks still require execution permission. Execution results appear in the conversation as running, allowed to continue, blocked, failed, or cancelled; configuration enablement does not indicate a successful execution.');
	}

	private getAccessibleContent(): string {
		const sources = this.displayedSources();
		const introduction = this.note?.textContent ?? this.scopeItems().find(item => item.id === this.scopeId)?.label;
		return [introduction, this.status.textContent, ...[...this.eventRows].filter(([, row]) => !row.domNode.hidden).flatMap(([event, row]) => [row.summary.getAttribute('aria-label') ?? row.title.textContent, row.description.textContent, ...sources.flatMap(source => source.hooks.filter(hook => hook.event === event && !this.hookRows.get(hook.id)?.domNode.hidden).flatMap(hook => [this.hookTitle(hook), ...this.fields(source, hook).map(([label, value]) => `${label}: ${value}`)]))])].join('\n');
	}

	private setLoadedStatus(): void {
		const sources = this.displayedSources();
		if (this.selectedProject && sources.length === 0) {
			this.setStatus('projectUnavailable', 'Open a Code session with access to this project’s configuration to view its Hooks.');
			return;
		}
		const hookCount = sources.reduce((sum, source) => sum + source.hooks.length, 0);
		this.setStatus('loaded', '{0} event types · {1} configured Hooks', [HookEvents.length, hookCount]);
	}

	private setStatus(key: string, text: string, parameters?: readonly (string | number)[]): void {
		this.statusMessage = { key, text, parameters };
		this.status.textContent = this.label(key, text, parameters);
	}

	private label(key: string, fallback: string, parameters?: readonly (string | number)[]): string {
		return this.localization.translate('ash.settings', `hooks.${key}`, fallback, parameters === undefined ? undefined : Object.fromEntries(parameters.map((value, index) => [String(index), value])));
	}
}

function eventName(event: HookEvent): string {
	return event[0]!.toUpperCase() + event.slice(1);
}

const EventDescriptions: Record<HookEvent, string> = {
	preToolUse: localize2({ bundle: 'ash.settings', key: 'hooks.events.preToolUse' }, 'Before a tool executes').original,
	postToolUse: localize2({ bundle: 'ash.settings', key: 'hooks.events.postToolUse' }, 'After a tool succeeds').original,
	postToolUseFailure: localize2({ bundle: 'ash.settings', key: 'hooks.events.postToolUseFailure' }, 'After a tool fails').original,
	postToolBatch: localize2({ bundle: 'ash.settings', key: 'hooks.events.postToolBatch' }, 'After a batch of tool calls completes').original,
	permissionDenied: localize2({ bundle: 'ash.settings', key: 'hooks.events.permissionDenied' }, 'After tool permission is denied').original,
	notification: localize2({ bundle: 'ash.settings', key: 'hooks.events.notification' }, 'When a notification reaches a client').original,
	userPromptSubmit: localize2({ bundle: 'ash.settings', key: 'hooks.events.userPromptSubmit' }, 'When the user submits a prompt').original,
	userPromptExpansion: localize2({ bundle: 'ash.settings', key: 'hooks.events.userPromptExpansion' }, 'When a slash command expands').original,
	sessionStart: localize2({ bundle: 'ash.settings', key: 'hooks.events.sessionStart' }, 'When a new session is created').original,
	stop: localize2({ bundle: 'ash.settings', key: 'hooks.events.stop' }, 'After a turn completes').original,
	stopFailure: localize2({ bundle: 'ash.settings', key: 'hooks.events.stopFailure' }, 'When a turn ends with an error').original,
	subagentStart: localize2({ bundle: 'ash.settings', key: 'hooks.events.subagentStart' }, 'When a subagent starts').original,
	subagentStop: localize2({ bundle: 'ash.settings', key: 'hooks.events.subagentStop' }, 'After a subagent produces its result').original,
	preCompact: localize2({ bundle: 'ash.settings', key: 'hooks.events.preCompact' }, 'Before context compaction').original,
	postCompact: localize2({ bundle: 'ash.settings', key: 'hooks.events.postCompact' }, 'After context compaction').original,
	preModelSwitch: localize2({ bundle: 'ash.settings', key: 'hooks.events.preModelSwitch' }, 'Before a model switch is requested').original,
	postModelSwitch: localize2({ bundle: 'ash.settings', key: 'hooks.events.postModelSwitch' }, 'After the session model changes').original,
	sessionEnd: localize2({ bundle: 'ash.settings', key: 'hooks.events.sessionEnd' }, 'When a session ends').original,
	permissionRequest: localize2({ bundle: 'ash.settings', key: 'hooks.events.permissionRequest' }, 'Before a permission request is shown').original,
	setup: localize2({ bundle: 'ash.settings', key: 'hooks.events.setup' }, 'When project setup starts').original,
	teammateIdle: localize2({ bundle: 'ash.settings', key: 'hooks.events.teammateIdle' }, 'When a teammate completes its assigned work').original,
	taskCreated: localize2({ bundle: 'ash.settings', key: 'hooks.events.taskCreated' }, 'When a plan step is created').original,
	taskCompleted: localize2({ bundle: 'ash.settings', key: 'hooks.events.taskCompleted' }, 'When a plan step completes').original,
	elicitation: localize2({ bundle: 'ash.settings', key: 'hooks.events.elicitation' }, 'Before MCP requests user input').original,
	elicitationResult: localize2({ bundle: 'ash.settings', key: 'hooks.events.elicitationResult' }, 'After the user answers MCP').original,
	configChange: localize2({ bundle: 'ash.settings', key: 'hooks.events.configChange' }, 'When session configuration changes').original,
	instructionsLoaded: localize2({ bundle: 'ash.settings', key: 'hooks.events.instructionsLoaded' }, 'When an instruction file is read').original,
	worktreeCreate: localize2({ bundle: 'ash.settings', key: 'hooks.events.worktreeCreate' }, 'Before a worktree is created').original,
	worktreeRemove: localize2({ bundle: 'ash.settings', key: 'hooks.events.worktreeRemove' }, 'Before a worktree is removed').original,
	cwdChanged: localize2({ bundle: 'ash.settings', key: 'hooks.events.cwdChanged' }, 'After the active directory changes').original,
	fileChanged: localize2({ bundle: 'ash.settings', key: 'hooks.events.fileChanged' }, 'When a watched file changes').original,
	directoryAdded: localize2({ bundle: 'ash.settings', key: 'hooks.events.directoryAdded' }, 'After a directory is added to a session').original,
	messageDisplay: localize2({ bundle: 'ash.settings', key: 'hooks.events.messageDisplay' }, 'When assistant text reaches a client').original,
	beforeTool: localize2({ bundle: 'ash.settings', key: 'hooks.events.beforeTool' }, 'Legacy event before a tool executes').original,
	afterTool: localize2({ bundle: 'ash.settings', key: 'hooks.events.afterTool' }, 'Legacy event after a tool succeeds or fails').original,
	turnCompleted: localize2({ bundle: 'ash.settings', key: 'hooks.events.turnCompleted' }, 'Legacy event after a turn completes').original,
};
