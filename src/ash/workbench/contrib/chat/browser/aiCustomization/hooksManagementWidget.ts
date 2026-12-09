import {
	defaultButtonStyles,
	defaultCountBadgeStyles,
	defaultInputBoxStyles,
	defaultSelectBoxStyles,
} from '../../../../../platform/theme/browser/defaultStyles.js';
import { h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { CountBadge } from '../../../../../base/browser/ui/countBadge/countBadge.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { SelectBox } from '../../../../../base/browser/ui/selectbox/selectbox.js';
import { TabList } from '../../../../../base/browser/ui/tablist/tabList.js';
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
import { HookEvents } from '../../common/promptSyntax/hookTypes.js';
import { IPromptsService } from '../../common/promptSyntax/service/promptsService.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { ILocalizationService } from '../../../../services/localization/common/localizationService.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { IAppServerRemoteAgentService } from '../../../../services/remote/common/appServerRemoteAgentService.js';
import { canAddHook, canEditHookConfiguration, getHookConfigurationResource, openHookConfiguration, projectHooksResource, showConfigureHooksQuickPick, type HookConfigurationTarget, type IHookQuickPickOptions } from '../promptSyntax/hookActions.js';
import '../../../preferences/browser/media/settingsCard.css';
import './media/aiCustomizationManagement.css';

interface HookConfigurationProject {
	readonly id: string;
	readonly name: string;
	readonly folders: readonly URI[];
}

type HooksManagementOptions = IHookQuickPickOptions & (
	| { readonly embedded?: false; }
	| { readonly embedded: true; readonly projects: { readonly onDidChange: Event<void>; list(): Promise<readonly HookConfigurationProject[]>; }; }
);

interface EventRow {
	readonly domNode: HTMLDetailsElement;
	readonly summary: HTMLElement;
	readonly title: HTMLElement;
	readonly description: HTMLElement;
	readonly count?: { readonly container: HTMLElement; readonly badge: CountBadge; };
	readonly empty: HTMLElement;
	readonly hooks: HTMLElement;
	readonly action: Button;
	readonly add?: Button;
}

interface HookRow {
	readonly domNode: HTMLElement;
	readonly title: HTMLElement;
	readonly fields: HTMLElement;
	readonly edit?: Button;
}

/** Displays backend declarations; editing remains with the owning TOML and text editor. */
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

	private async refresh(): Promise<void> {
		const version = ++this.loadVersion;
		const sessionId = this.chats.getActiveConversation()?.sessionId;
		if (sessionId !== this.loadedSessionId) this.sources = undefined;
		this.domNode.setAttribute('aria-busy', 'true');
		this.setStatus('loading', 'Loading Hooks…');
		this.render();
		try {
			const [hooks, projects] = await Promise.allSettled([
				this.prompts.getHooks(CancellationToken.None, sessionId),
				this.options.embedded ? this.options.projects.list() : Promise.resolve(undefined),
			]);
			if (version !== this.loadVersion || !this.visible || sessionId !== this.chats.getActiveConversation()?.sessionId) return;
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
			if (version !== this.loadVersion || !this.visible || sessionId !== this.chats.getActiveConversation()?.sessionId) return;
			this.sources = undefined;
			this.setStatus('failed', 'Could not load Hooks: {0}', [error instanceof Error ? error.message : String(error)]);
			this.render();
		} finally {
			if (version === this.loadVersion && !this.isDisposed) this.domNode.setAttribute('aria-busy', 'false');
		}
	}

	private createEventRow(event: HookEvent): EventRow {
		const document = this.domNode.ownerDocument;
		const domNode = h(document, 'details');
		domNode.className = 'ash-hooks-event';
		domNode.dataset.hookEvent = event;
		const summary = h(document, 'summary');
		const description = h(document, this.options.embedded ? 'span' : 'p', { className: 'ash-hooks-event-description' });
		const empty = h(document, 'p');
		const hooks = h(document, 'div');
		const actions = h(document, 'div');
		actions.className = 'ash-hooks-toolbar';
		let title = summary;
		let count: EventRow['count'];
		const action = this.button(actions, this.options.embedded ? 'edit-event' : 'ask-event');
		const add = this.options.embedded ? this.button(actions, 'add-event') : undefined;
		if (add) { add.element.dataset.hookTrigger = event; }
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
			summary.setAttribute('aria-describedby', description.id);
			label.append(heading, description);
			appendIcon(Lxicon.hook, summary);
			summary.append(label);
			appendIcon(Lxicon.chevronDown, summary);
			const details = h(document, 'div', { className: 'ash-hooks-event-body' });
			details.append(empty, hooks, actions);
			domNode.append(summary, details);
		} else {
			action.element.dataset.hookTrigger = event;
			domNode.append(summary, description, actions, empty, hooks);
		}
		const row = { domNode, summary, title, description, count, empty, hooks, action, add };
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
				row.action.label = this.label('editButton', 'Edit');
				row.action.element.setAttribute('aria-label', this.label('editEvent', 'Edit {0} configuration', [eventName(event)]));
				if (row.add) {
					row.add.label = this.label('addButton', 'Add Hook');
					row.add.element.setAttribute('aria-label', this.label('addEvent', 'Add {0} Hook', [eventName(event)]));
				}
			} else {
				row.action.label = this.label('ask', 'Ask Ash to configure');
			}
			row.empty.textContent = this.label('empty', 'No Hooks configured for this event.');
			row.empty.hidden = !countKnown || matches.length !== 0;
			row.domNode.hidden = !HookEvents.includes(event as typeof HookEvents[number]) && matches.length === 0;
			for (const { source, hook } of matches) {
				let hookRow = this.hookRows.get(hook.id);
				if (!hookRow) {
					hookRow = this.createHookRow(hook.id);
					this.hookRows.set(hook.id, hookRow);
				}
				hookRow.title.textContent = this.options.embedded ? hook.id : `${hook.id} · ${this.enablement(hook)}`;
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

	private createHookRow(id: string): HookRow {
		const document = this.domNode.ownerDocument;
		const domNode = h(document, this.options.embedded ? 'div' : 'details', { className: 'ash-hooks-declaration' });
		domNode.dataset.hookId = id;
		const title = h(document, this.options.embedded ? 'p' : 'summary', { className: 'ash-hooks-declaration-title' });
		const fields = h(document, 'dl');
		domNode.append(title, fields);
		if (this.options.embedded) { return { domNode, title, fields }; }
		const resources = this.hookResources.set(id, new DisposableStore());
		const actions = h(document, 'div', { className: 'ash-hooks-toolbar' });
		const edit = this.button(actions, 'edit-hook', id, resources);
		edit.label = this.label('edit', 'Edit TOML');
		const ask = this.button(actions, 'ask-hook', id, resources);
		ask.label = this.label('ask', 'Ask Ash to configure');
		domNode.append(actions);
		return { domNode, title, fields, edit };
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
				hookRow.domNode.hidden = !eventMatches && !matches([hook.id, source.configPath, hook.program, ...hook.args, ...hook.toolNames]);
				hasVisibleHook ||= !hookRow.domNode.hidden;
			}
			row.domNode.hidden = (!HookEvents.includes(event as typeof HookEvents[number]) && entries.length === 0) || (!eventMatches && !hasVisibleHook);
		}
		if (this.options.embedded) {
			this.events.hidden = ![...this.eventRows.values()].some(row => !row.domNode.hidden);
		}
	}

	private fields(source: HookSource, hook: HookDeclaration): readonly (readonly [string, string])[] {
		return [
			[this.label('event', 'Event'), eventName(hook.event)],
			[this.label('state', 'State'), this.enablement(hook)],
			[this.label('source', 'Source file'), source.configPath],
			[this.label('matcher', 'Tool names'), JSON.stringify(hook.toolNames)],
			[this.label('program', 'Program'), hook.program],
			[this.label('args', 'Arguments'), JSON.stringify(hook.args)],
		];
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

	private scopeItems(): { id: string; label: string; tooltip?: string; }[] {
		if (this.options.embedded) {
			return [
				{ id: 'user', label: this.localization.translate('ash.settings', 'target.user', 'User') },
				...this.projects.map(project => ({
					id: `project:${project.id}`,
					label: project.name,
					tooltip: project.folders.map(folder => folder.fsPath).join('\n') || undefined,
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
			return this.projectConfigResources()
				.filter(resource => this.workspace.getWorkspaceFolder(resource) !== null)
				.map(resource => sources.find(source => extUri.isEqual(this.sourceResource(source), resource))
					?? { configPath: resource.fsPath, namespace: undefined });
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
		const canAdd = targets.some(canAddHook);
		for (const row of this.eventRows.values()) {
			row.action.enabled = this.options.embedded ? canEdit : !!source;
			if (row.add) {
				row.add.enabled = canAdd;
				row.add.element.title = canAdd ? '' : this.label('addUnavailable', 'Load the Hook configuration before adding a Hook.');
			}
		}
	}

	private async performAction(button: HTMLButtonElement): Promise<void> {
		if (this.actionPending || this.isDisposed || !this.visible) return;
		if (this.sources && this.loadedSessionId !== this.chats.getActiveConversation()?.sessionId) { await this.refresh(); return; }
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
			const addEvent = button.dataset.hookAction === 'add-event' ? button.dataset.hookTrigger as HookEvent : undefined;
			const targets = id ? (source ? [source] : []) : this.editScopeTargets().filter(target => this.canEdit(target) && (!addEvent || canAddHook(target)));
			const target = targets.length > 1 ? await this.pickProjectConfig(targets) : targets[0];
			if (!target) { return; }
			if (this.isDisposed || !this.visible || version !== this.loadVersion || scopeId !== this.selectedScopeId) { return; }
			await this.instantiation.invokeFunction(openHookConfiguration, target, this.options, addEvent);
			if (!this.isDisposed && version === this.loadVersion && this.visible) { this.setStatus('opened', 'Configuration opened. Save it, then choose Refresh.'); }

		} catch (error) {
			if (!isCancellationError(error) && !this.isDisposed && version === this.loadVersion && this.visible) this.setStatus('actionFailed', 'Could not configure Hooks: {0}', [error instanceof Error ? error.message : String(error)]);
		} finally {
			this.actionPending = false;
			if (!this.isDisposed) { button.disabled = false; this.updateActions(); }
		}
	}

	private getAccessibilityHelp(): string {
		if (this.options.embedded) {
			return localize({ bundle: 'ash.settings', key: 'hooks.settingsHelp' }, 'Agent Hooks\nUse Left and Right Arrow to move between the User and Code project tabs. Press Enter or Space to show Hooks for the focused tab. Use Tab to reach Refresh, search, and event rows. Each row shows when the event triggers. Press Enter or Space on a row to show or hide its Hook declarations. Edit opens the selected Hook file. Add Hook opens the file with a disabled draft and selects the program. Search filters event names, descriptions, Hook IDs, commands, and paths. Hooks require execution permission.');
		}
		return localize({ bundle: 'ash.settings', key: 'hooks.help' }, 'Agent Hooks\nThis page shows Hook declarations and their Enabled or Disabled configuration state. Use Tab and Shift+Tab to reach search, the configuration scope, Edit TOML, Ask Ash, Refresh, Configure Hooks, and events. Press Enter or Space on an event or Hook to expand its details. Search filters event names, Hook IDs, commands, and paths. Configure Hooks selects an event, then an existing Hook or a scope for a new draft. Edit TOML opens the selected configuration. Saving a listed configuration refreshes this page when it is visible; Refresh reloads declarations manually. Search and expanded details are preserved for declarations with the same ID. Ask Ash appends a configuration request to the current chat draft without sending it. Configured Hooks still require execution permission. Execution results appear in the conversation as running, allowed to continue, blocked, failed, or cancelled; configuration enablement does not indicate a successful execution.');
	}

	private getAccessibleContent(): string {
		const sources = this.displayedSources();
		const introduction = this.note?.textContent ?? this.scopeItems().find(item => item.id === this.scopeId)?.label;
		return [introduction, this.status.textContent, ...[...this.eventRows].filter(([, row]) => !row.domNode.hidden).flatMap(([event, row]) => [row.summary.getAttribute('aria-label') ?? row.title.textContent, row.description.textContent, ...sources.flatMap(source => source.hooks.filter(hook => hook.event === event && !this.hookRows.get(hook.id)?.domNode.hidden).flatMap(hook => [hook.id, ...this.fields(source, hook).map(([label, value]) => `${label}: ${value}`)]))])].join('\n');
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
