import type { ManagementFormField, ManagementFormModel } from '../../../../services/management/common/managementForms.js';
import type { SettingsCompositionItem, SettingsCompositionModel } from '../../../preferences/browser/settingsTree.js';
import { SettingsSearchQuery } from '../../../preferences/browser/settingsTreeModels.js';
import {
	defaultButtonStyles,
	defaultInputBoxStyles,
	defaultSelectBoxStyles,
} from '../../../../../platform/theme/browser/defaultStyles.js';
import { h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox } from '../../../../../base/browser/ui/selectbox/selectbox.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { Disposable, DisposableStore, DisposableMap, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Emitter, type Event } from '../../../../../base/common/event.js';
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

interface EventRow {
	readonly domNode: HTMLElement;
	readonly summary: HTMLElement;
	readonly description: HTMLElement;
	readonly empty: HTMLElement;
	readonly hooks: HTMLElement;
	readonly action: Button;
}

interface HookRow {
	readonly domNode: HTMLElement;
	readonly title: HTMLElement;
	readonly fields: HTMLElement;
	readonly edit?: Button;
}

/** The IDE customization editor for inspecting and opening Hook files. */
export class HooksManagementWidget extends Disposable {
	readonly domNode: HTMLElement;
	private readonly status: HTMLElement;
	private readonly note: HTMLElement;
	private readonly toolbar: HTMLElement;
	private readonly scope: SelectBox;
	private readonly edit: Button;
	private readonly ask: Button;
	private readonly search: InputBox;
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
		private readonly options: IHookQuickPickOptions,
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
		container.append(this.domNode);
		this.status = h(document, 'p');
		this.status.setAttribute('role', 'status');
		this.status.setAttribute('aria-live', 'polite');
		const toolbar = this.toolbar = h(document, 'div');
		const refreshLabel = this.label('refresh', 'Refresh');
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
		this.domNode.append(this.status);
		this.search = this._register(new InputBox(this.domNode, {
			inputBoxStyles: defaultInputBoxStyles,
			type: 'search',
			placeholder: this.label('search', 'Search events, Hooks, commands, or paths'),
			ariaLabel: this.label('search', 'Search events, Hooks, commands, or paths'),
			presentation: 'field',
		}));
		this._register(this.search.onDidChange(() => this.filter()));
		for (const event of HookEvents) this.createEventRow(event);
		this._register(this.prompts.onDidChangeHooks(() => { if (this.visible) void this.refresh(); }));
		this._register(this.textFiles.onDidSave(event => {
			if (this.visible && this.sources?.some(source => extUri.isEqual(this.sourceResource(source), event.resource))) {
				this.refreshAfterSave.schedule();
			}
		}));
		this._register(this.workspace.onDidChangeWorkspace(() => this.changeSourceContext()));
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
		this._register(this.contextKeys.createScoped(this.domNode)).createKey(contextId, true);
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 105, name: `${contextId}-${type}`, when: ContextKeyExpr.has(contextId),
				getProvider: (_accessor, target) => {
					const focused = target ?? document.activeElement;
					if (!this.visible || !isHTMLElement(focused) || !this.domNode.contains(focused)) return undefined;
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
		return this.chats.getActiveConversation()?.sessionId;
	}

	private async refresh(): Promise<void> {
		const version = ++this.loadVersion;
		const sessionId = this.sessionId;
		if (sessionId !== this.loadedSessionId) this.sources = undefined;
		this.domNode.setAttribute('aria-busy', 'true');
		this.setStatus('loading', 'Loading Hooks…');
		this.render();
		try {
			const hooks = await this.prompts.getHooks(CancellationToken.None, sessionId);
			if (version !== this.loadVersion || !this.visible || sessionId !== this.sessionId) return;
			this.sources = hooks;
			this.loadedSessionId = sessionId;
			const hookCount = hooks.reduce((sum, source) => sum + source.hooks.length, 0);
			this.setStatus('loaded', '{0} event types · {1} configured Hooks', [HookEvents.length, hookCount]);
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

	private createEventRow(event: HookEvent): void {
		const document = this.domNode.ownerDocument;
		const domNode = h(document, 'details', { className: 'ash-hooks-event' });
		domNode.dataset.hookEvent = event;
		const summary = h(document, 'summary');
		const description = h(document, 'p', { className: 'ash-hooks-event-description' });
		const empty = h(document, 'p');
		const hooks = h(document, 'div');
		const actions = h(document, 'div', { className: 'ash-hooks-toolbar' });
		const action = this.button(actions, 'ask-event');
		action.element.dataset.hookTrigger = event;
		domNode.append(summary, description, actions, empty, hooks);
		this.eventRows.set(event, { domNode, summary, description, empty, hooks, action });
		this.domNode.append(domNode);
	}

	private render(): void {
		if (this.statusMessage) this.status.textContent = this.label(this.statusMessage.key, this.statusMessage.text, this.statusMessage.parameters);
		const hint = this.accessibleView.getOpenAriaHint(AccessibilityVerbositySettingId.HooksSettings);
		this.domNode.setAttribute('aria-label', `${this.label('aria', 'Agent Hooks')}${hint ? ` ${hint}` : ''}`);
		this.note.textContent = this.label('note', 'Choose a scope to edit its TOML or ask Ash to configure it. Hook declarations do not grant execution permission. Save the file, then refresh to check your changes.');
		this.scope.setAriaLabel(this.label('scope', 'Configuration scope'));
		this.edit.label = this.label('edit', 'Edit TOML');
		this.ask.label = this.label('ask', 'Ask Ash to configure');
		this.scope.setOptions(this.scopeItems().map(({ id, label }) => ({ value: id, label })));
		const sources = this.sources ?? [];
		const countKnown = !!this.sources;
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
			row.summary.textContent = countKnown ? this.label('eventCount', '{0} · {1} configured', [name, matches.length]) : name;
			row.description.textContent = this.label(`events.${event}`, EventDescriptions[event]);
			row.action.label = this.label('ask', 'Ask Ash to configure');
			row.empty.hidden = !countKnown || matches.length !== 0;
			row.domNode.hidden = !HookEvents.includes(event as typeof HookEvents[number]) && matches.length === 0;
			for (const { source, hook } of matches) {
				let hookRow = this.hookRows.get(hook.id);
				if (!hookRow) {
					hookRow = this.createHookRow(hook);
					this.hookRows.set(hook.id, hookRow);
				}
				const title = hookTitle(hook, this.formatHookLabel);
				hookRow.title.textContent = `${title} · ${hookEnablement(hook, this.formatHookLabel)}`;
				hookRow.fields.replaceChildren();
				for (const [label, value] of hookFields(source, hook, this.formatHookLabel)) {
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
		const domNode = h(document, 'details', { className: 'ash-hooks-declaration' });
		domNode.dataset.hookId = id;
		const title = h(document, 'summary', { className: 'ash-hooks-declaration-title' });
		const fields = h(document, 'dl');
		const resources = this.hookResources.set(id, new DisposableStore());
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

	private filter(): void {
		const terms = this.search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
		const matches = (values: readonly string[]): boolean => terms.every(term => values.join(' ').toLowerCase().includes(term));
		const sources = this.sources ?? [];
		for (const [event, row] of this.eventRows) {
			const entries = sources.flatMap(source => source.hooks.filter(hook => hook.event === event).map(hook => ({ source, hook })));
			const eventMatches = matches([eventName(event), row.description.textContent ?? '']);
			let hasVisibleHook = false;
			for (const { source, hook } of entries) {
				const hookRow = this.hookRows.get(hook.id)!;
				hookRow.domNode.hidden = !eventMatches && !matches([hookTitle(hook, this.formatHookLabel), hook.id, source.configPath, hook.program, ...hook.args, ...hook.toolNames]);
				hasVisibleHook ||= !hookRow.domNode.hidden;
			}
			row.domNode.hidden = (!HookEvents.includes(event as typeof HookEvents[number]) && entries.length === 0) || (!eventMatches && !hasVisibleHook);
		}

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
		return [
			{ id: 'user', label: this.label('user', 'User configuration') },
			...this.workspace.getWorkspace().folders.map(folder => ({
				id: folder.id,
				label: this.label('project', 'Project: {0}', [folder.name]),
			})),
		];
	}

	private get selectedScopeId(): string { return this.scope.value ?? 'user'; }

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
		const target = this.selectedConfiguration();
		return target ? [target] : [];
	}

	private canEdit(source: HookConfigurationTarget): boolean {
		return this.instantiation.invokeFunction(canEditHookConfiguration, source);
	}

	private updateActions(): void {
		const source = this.selectedConfiguration();
		const targets = this.editScopeTargets().filter(target => this.canEdit(target));
		const canEdit = targets.length > 0;
		this.edit.enabled = canEdit;
		this.edit.element.title = source && !this.canEdit(source) ? this.label('editUnavailable', 'Edit this configuration on its owning host, or ask Ash to configure it.') : source?.configPath ?? '';
		this.ask.enabled = !!source;
		for (const row of this.eventRows.values()) {
			row.action.enabled = !!source;
			row.empty.textContent = this.label('empty', 'No Hooks configured for this event.');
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
			const target = id ? source : this.editScopeTargets().find(target => this.canEdit(target));
			if (!target || this.isDisposed || !this.visible || version !== this.loadVersion || scopeId !== this.selectedScopeId) return;
			await this.instantiation.invokeFunction(openHookConfiguration, target, this.options);
		} catch (error) {
			if (!isCancellationError(error) && !this.isDisposed && version === this.loadVersion && this.visible) this.setStatus('actionFailed', 'Could not configure Hooks: {0}', [error instanceof Error ? error.message : String(error)]);
		} finally {
			this.actionPending = false;
			if (!this.isDisposed) { button.disabled = false; this.updateActions(); }
		}
	}

	private getAccessibilityHelp(): string {
		return localize({ bundle: 'ash.settings', key: 'hooks.help' }, 'Agent Hooks\nThis page shows Hook declarations and their Enabled or Disabled configuration state. Use Tab and Shift+Tab to reach search, the configuration scope, Edit TOML, Ask Ash, Refresh, Configure Hooks, and events. Press Enter or Space on an event or Hook to expand its details. Search filters event names, Hook IDs, commands, and paths. Configure Hooks selects an event, then opens an existing Hook or the configuration file for a scope. Edit TOML opens the selected configuration. Saving a listed configuration refreshes this page when it is visible; Refresh reloads declarations manually. Search and expanded details are preserved for declarations with the same ID. Ask Ash appends a configuration request to the current chat draft without sending it. Configured Hooks still require execution permission. Execution results appear in the conversation as running, allowed to continue, blocked, failed, or cancelled; configuration enablement does not indicate a successful execution.');
	}

	private getAccessibleContent(): string {
		const sources = this.sources ?? [];
		const introduction = this.note.textContent;
		return [introduction, this.status.textContent, ...[...this.eventRows].filter(([, row]) => !row.domNode.hidden).flatMap(([event, row]) => [row.summary.textContent, row.description.textContent, ...sources.flatMap(source => source.hooks.filter(hook => hook.event === event && !this.hookRows.get(hook.id)?.domNode.hidden).flatMap(hook => [hookTitle(hook, this.formatHookLabel), ...hookFields(source, hook, this.formatHookLabel).map(([label, value]) => `${label}: ${value}`)]))])].join('\n');
	}

	private setStatus(key: string, text: string, parameters?: readonly (string | number)[]): void {
		this.statusMessage = { key, text, parameters };
		this.status.textContent = this.label(key, text, parameters);
	}

	private label(key: string, fallback: string, parameters?: readonly (string | number)[]): string {
		return this.localization.translate('ash.settings', `hooks.${key}`, fallback, parameters === undefined ? undefined : Object.fromEntries(parameters.map((value, index) => [String(index), value])));
	}

	private readonly formatHookLabel: HookLabel = (key, fallback, parameters) => this.label(key, fallback, parameters);
}

interface HooksSettingsOptions {
	readonly projects: { readonly onDidChange: Event<void>; list(): Promise<readonly HookConfigurationProject[]>; };
	readonly session: { readonly onDidChange: Event<void>; getId(): string | undefined; };
}

type HookForm = ManagementFormModel & { readonly itemId: string; readonly records?: never; };
type HookEntry = { readonly source: HookSource; readonly hook: HookDeclaration; };

/** Projects declarations and their owning sources into the Settings tree. */
export class HooksSettings extends Disposable implements SettingsCompositionModel {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	readonly loadForSearch = true;
	private readonly refreshAfterSave = this._register(new RunOnceScheduler(() => { void this.refresh(); }, 100));
	private readonly scopeForm: HookForm;
	private readonly eventForms = new Map<HookEvent, HookForm>();
	private readonly hookForms = new Map<string, HookForm>();
	private readonly expandedEvents = new Set<HookEvent>();
	private readonly entries = new Map<string, HookEntry>();
	private readonly groups = new Map<HookEvent, readonly HookEntry[]>();
	private readonly editorOptions: IHookQuickPickOptions = { editorTarget: 'modalGroup' };
	private projects: readonly HookConfigurationProject[] = [];
	private sources: readonly HookSource[] | undefined;
	private scopeId = 'user';
	private filter = '';
	private searchKey = '';
	private readonly collapsedResults = new Set<HookEvent>();
	private request = 0;
	private loadedSession: string | undefined;
	private loading = false;
	private visible = false;
	private pendingWrite: string | undefined;
	private editing = false;
	private status: { readonly text: string; readonly error?: boolean; } | undefined;

	constructor(
		private readonly options: HooksSettingsOptions,
		@IPromptsService private readonly prompts: IPromptsService,
		@ITextFileService textFiles: ITextFileService,
		@IWorkingCopyService private readonly workingCopies: IWorkingCopyService,
		@IAppServerRemoteAgentService remote: IAppServerRemoteAgentService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ILocalizationService private readonly localization: ILocalizationService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		const settings = this;
		this.scopeForm = {
			itemId: 'sessions.hooks', groupId: null, categoryId: 'hooks', hideInnerTitle: true,
			get title() { return settings.label('aria', 'Agent Hooks'); }, description: '',
			get help() { return hooksSettingsHelp(); },
			get ariaBusy() { return settings.loading; },
			get fields() { return settings.scopeFields(); },
		};
		this._register(options.projects.onDidChange(() => { void this.refresh(); }));
		let session = this.sessionId;
		this._register(options.session.onDidChange(() => {
			if (session === this.sessionId) return;
			session = this.sessionId;
			this.invalidate();
		}));
		this._register(workspace.onDidChangeWorkspace(() => this.invalidate()));
		this._register(remote.onDidChangeConnection(() => this.invalidate()));
		this._register(remote.onDidChangeConnectionState(state => this.invalidate(state !== 'connected')));
		this._register(prompts.onDidChangeHooks(() => { void this.refresh(); }));
		this._register(textFiles.onDidSave(({ resource }) => {
			if (this.visible && this.sources?.some(source => extUri.isEqual(this.resource(source), resource))) {
				this.refreshAfterSave.schedule();
			}
		}));
	}

	private get sessionId(): string | undefined { return this.options.session.getId(); }
	private get selectedProject(): HookConfigurationProject | undefined { return this.projects.find(project => `project:${project.id}` === this.scopeId); }

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (visible) void this.refresh();
		else {
			this.request++;
			this.loading = false;
			this.refreshAfterSave.cancel();
		}
	}

	private invalidate(disconnected = false): void {
		this.request++;
		this.loading = false;
		this.sources = undefined;
		if (!disconnected && this.visible) void this.refresh();
		else {
			this.status = { text: this.label('disconnected', 'App Server is disconnected.') };
			this.changed.fire();
		}
	}

	private async refresh(): Promise<void> {
		if (!this.visible || this.isDisposed) return;
		const request = ++this.request;
		const session = this.sessionId;
		if (this.loadedSession !== session) this.sources = undefined;
		this.loading = true;
		this.status = undefined;
		this.changed.fire();
		const [hooks, projects] = await Promise.allSettled([
			this.prompts.getHooks(CancellationToken.None, session),
			this.options.projects.list(),
		]);
		if (!this.visible || this.isDisposed || this.request !== request || this.sessionId !== session) return;
		this.loading = false;
		this.loadedSession = session;
		this.sources = hooks.status === 'fulfilled' ? hooks.value : undefined;
		if (projects.status === 'fulfilled') {
			this.projects = projects.value;
			if (!this.selectedProject) this.scopeId = 'user';
		}
		if (hooks.status === 'rejected') {
			this.status = { text: this.label('failed', 'Could not load Hooks: {0}', [String(hooks.reason instanceof Error ? hooks.reason.message : hooks.reason)]), error: true };
		} else if (projects.status === 'rejected') {
			this.status = { text: this.label('projectsFailed', 'Could not load Code projects: {0}', [String(projects.reason instanceof Error ? projects.reason.message : projects.reason)]), error: true };
		}
		this.changed.fire();
	}

	getItems(query: SettingsSearchQuery): readonly SettingsCompositionItem[] {
		if (!this.visible) return [{ kind: 'form', model: this.scopeForm, children: [], editorToolbar: true }];
		this.groups.clear();
		this.entries.clear();
		const byEvent = new Map<HookEvent, HookEntry[]>(HookEvents.map(event => [event, []]));
		for (const source of this.scopeSources()) for (const hook of source.hooks) {
			const entry = { source, hook };
			this.entries.set(this.hookNodeId(entry), entry);
			const matches = byEvent.get(hook.event);
			if (matches) matches.push(entry);
			else byEvent.set(hook.event, [entry]);
		}
		for (const [event, entries] of byEvent) this.groups.set(event, entries);
		for (const id of this.hookForms.keys()) if (!this.entries.has(id)) this.hookForms.delete(id);
		const localQuery = new SettingsSearchQuery(query.isEmpty ? this.filter : '');
		const activeQuery = query.isEmpty ? localQuery : query;
		const searchKey = activeQuery.isEmpty ? '' : activeQuery.key;
		if (this.searchKey !== searchKey) this.collapsedResults.clear();
		this.searchKey = searchKey;
		const events: SettingsCompositionItem[] = [];
		for (const [event, entries] of byEvent) {
			const eventDescription = this.eventDescription(event);
			const eventTitle = eventName(event);
			const eventForm = this.eventForm(event);
			const eventMatches = localQuery.matches({ id: eventForm.itemId, title: eventTitle, description: eventDescription });
			const visible = eventMatches ? entries : entries.filter(entry => localQuery.matches({
				id: this.hookNodeId(entry), title: eventTitle, description: eventDescription, keywords: this.hookKeywords(entry),
			}));
			if (!eventMatches && visible.length === 0) continue;
			events.push({
				kind: 'form', model: eventForm, transient: true,
				children: visible.map(entry => ({ kind: 'form', model: this.hookForm(this.hookNodeId(entry)), transient: true })),
			});
		}
		return [{ kind: 'form', model: this.scopeForm, children: events, editorToolbar: true }];
	}

	private scopeFields(): readonly ManagementFormField[] {
		const global = this.label('globalScopeDescription', 'Current user configuration, applies across projects');
		const project = this.label('projectScopeDescription', 'Applies only to this project');
		const search = this.label('search', 'Search events, Hooks, commands, or paths');
		const sources = this.scopeSources();
		const status = this.status?.text || (this.loading
			? this.label('loading', 'Loading Hooks…')
			: this.selectedProject && !sources.length
				? this.label('projectUnavailable', 'Open a Code session with access to this project’s configuration to view its Hooks.')
				: this.sources ? this.label('loaded', '{0} event types · {1} configured Hooks', [HookEvents.length, this.entries.size]) : '');
		return [
			{
				id: 'scope', kind: 'tabs', label: this.label('scope', 'Configuration scope'), value: this.scopeId,
				options: [
					{ id: 'user', label: this.label('globalScope', 'Global'), tooltip: global, ariaDescription: global },
					...this.projects.map(({ id, name, folders }) => ({
						id: `project:${id}`, label: name, tooltip: [project, ...folders.map(folder => folder.fsPath)].join('\n'), ariaDescription: project,
					})),
				],
				setValue: value => {
					if (this.scopeId === value) return;
					this.scopeId = value;
					if (!this.status?.error) this.status = undefined;
					this.changed.fire();
				},
			},
			{
				id: 'refresh', kind: 'action', label: this.label('refresh', 'Refresh'), icon: Lxicon.refresh, iconOnly: true,
				presentation: 'heading', tone: 'quiet', enabled: true, run: () => this.refresh(),
			},
			{ id: 'status', kind: 'status', text: status, error: this.status?.error },
			{
				id: 'search', kind: 'text', inputType: 'search', label: search, placeholder: search,
				enabled: true, value: this.filter,
				setValue: value => { this.filter = value; this.changed.fire(); },
			},
		];
	}

	private eventForm(event: HookEvent): HookForm {
		let form = this.eventForms.get(event);
		if (!form) {
			const settings = this;
			const title = eventName(event);
			const id = `sessions.hooks.${event.toLowerCase()}`;
			form = {
				itemId: id, categoryId: 'hooks', groupId: null, title, showDescription: true,
				get description() { return settings.eventDescription(event); },
				get help() { return hooksSettingsHelp(); },
				get disclosure() {
					const count = settings.countKnown ? settings.groups.get(event)?.length ?? 0 : undefined;
					return {
						label: title, count,
						ariaLabel: count === undefined ? title : settings.label('eventCount', '{0} · {1} configured', [title, count]),
						expanded: settings.searchKey ? !settings.collapsedResults.has(event) : settings.expandedEvents.has(event),
						setExpanded: (expanded: boolean) => {
							const stored = settings.searchKey ? settings.collapsedResults : settings.expandedEvents;
							if (expanded === !settings.searchKey) stored.add(event);
							else stored.delete(event);
							settings.changed.fire();
						},
					};
				},
				get fields() { return settings.eventFields(id, event); },
			};
			this.eventForms.set(event, form);
		}
		return form;
	}

	private eventFields(id: string, event: HookEvent): readonly ManagementFormField[] {
		const entries = this.groups.get(event) ?? [];
		const sources = [...new Set(entries.map(entry => entry.source))];
		const builtin = entries.filter(entry => entry.hook.builtin);
		const targets = this.editTargets();
		const title = eventName(event);
		const enabled = sources.every(source => !source.pausedEvents.includes(event));
		const canToggle = sources.every(source => !!source.setEventEnablement);
		const scope = this.selectedProject?.name ?? this.label('globalScope', 'Global');
		const description = !canToggle ? this.readOnly
			: !enabled && sources.some(source => !source.pausedEvents.includes(event))
				? this.label('eventPartiallyPaused', 'This event is paused in some project folders. Turn on to resume it in all listed folders.')
				: this.label('eventEnablementDescription', 'Control all {0} Hooks in {1}. Individual settings are retained.', [title, scope]);
		return [
			{
				id: 'enabled', kind: 'boolean', label: this.label('eventEnablementSwitch', 'Enable {0} Hook group', [title]),
				description, presentation: 'heading', hidden: !sources.length, value: enabled, enabled: canToggle, busy: this.pendingWrite === id,
				setValue: value => {
					const changed = sources.filter(source => source.pausedEvents.includes(event) === value);
					if (!canToggle || !changed.length) return;
					void this.save(id, changed, async () => {
						// Each folder holds its own revision. Refresh only after every write settles.
						const results = await Promise.allSettled(changed.map(source => source.setEventEnablement!(event, value)));
						const failure = results.find(result => result.status === 'rejected');
						if (failure) throw failure.reason;
					});
				},
			},
			{
				id: 'empty', kind: 'status', text: entries.length || !this.countKnown ? '' : targets.length
					? this.label('emptyEdit', 'Choose Edit Configuration to add a Hook for this event.')
					: this.label('empty', 'No Hooks configured for this event.')
			},
			{
				id: 'edit', kind: 'action', label: builtin.length ? this.label('viewBuiltinConfiguration', 'View Built-in Configuration') : this.label('editButton', 'Edit Configuration'),
				ariaLabel: builtin.length ? this.label('viewBuiltinEvent', 'View {0} built-in configuration', [title]) : this.label('editEvent', 'Edit {0} configuration', [title]),
				enabled: !this.editing && (builtin.length > 0 || targets.length > 0), presentation: 'inline',
				run: () => builtin.length ? this.viewBuiltins(event, builtin) : this.edit(targets, event),
			},
		];
	}

	private hookForm(id: string): HookForm {
		let model = this.hookForms.get(id);
		if (!model) {
			const settings = this;
			model = {
				itemId: id, categoryId: 'hooks', groupId: null,
				get title() { return hookTitle(settings.entries.get(id)!.hook, settings.formatHookLabel); },
				get description() { return ''; },
				get keywords() { return settings.hookKeywords(settings.entries.get(id)!); },
				get help() { return hooksSettingsHelp(); },
				get fields() { return settings.hookFields(id, settings.entries.get(id)!); },
			};
			this.hookForms.set(id, model);
		}
		return model;
	}

	private hookFields(id: string, entry: HookEntry): readonly ManagementFormField[] {
		const { source, hook } = entry;
		const title = hookTitle(hook, this.formatHookLabel);
		return [
			{
				id: 'enabled', kind: 'boolean', label: this.label('enablementSwitch', 'Enable Hook {0}', [title]),
				description: !source.setEnablement ? this.readOnly : source.pausedEvents.includes(hook.event)
					? this.label('eventPaused', 'This event’s Hook group is paused.') : '',
				value: hook.enabled, enabled: !!source.setEnablement, busy: this.pendingWrite === id,
				setValue: value => { if (source.setEnablement) void this.save(id, [source], () => source.setEnablement!(hook.id, value)); },
			},
			{ id: 'details', kind: 'report', label: title, blocks: [{ kind: 'list', rows: hookFields(source, hook, this.formatHookLabel).map(([title, text]) => ({ title, text })) }] },
			{
				id: 'edit', kind: 'action', label: this.label('editButton', 'Edit Configuration'),
				ariaLabel: this.label('editDeclaration', 'Edit Hook {0}', [title]),
				enabled: !this.editing && this.canEdit(source), hidden: !!hook.builtin, presentation: 'inline',
				run: () => this.edit([source], hook.event, hook.id),
			},
		];
	}

	private async edit(targets: readonly HookConfigurationTarget[], event: HookEvent, hookId?: string): Promise<void> {
		await this.runEdit(async isCurrent => {
			const items = targets.map(target => ({ label: target.configPath, target }));
			const target = items.length > 1 ? await this.pickTarget(items) : targets[0];
			if (!target || !isCurrent()) return;
			const existing = hookId ?? this.groups.get(event)?.find(entry => entry.source === target && !entry.hook.builtin)?.hook.id;
			await this.instantiation.invokeFunction(openHookConfiguration, target, this.editorOptions, existing);
		});
	}

	private async pickTarget(items: readonly { label: string; target: HookConfigurationTarget; }[]): Promise<HookConfigurationTarget | undefined> {
		using picker = this.quickInput.createQuickPick<typeof items[number]>();
		using listeners = new DisposableStore();
		picker.items = items;
		picker.ariaLabel = picker.placeholder = this.label('selectProjectConfig', 'Select a project configuration file');
		return await new Promise(resolve => {
			listeners.add(picker.onDidAccept(() => resolve(picker.selectedItems[0]?.target)));
			listeners.add(picker.onDidHide(() => resolve(undefined)));
			picker.show();
		});
	}

	private async viewBuiltins(event: HookEvent, entries: readonly HookEntry[]): Promise<void> {
		await this.runEdit(async () => {
			const title = this.label('builtinConfigurationTitle', '{0} Built-in Hooks', [eventName(event)]);
			await this.instantiation.invokeFunction(openBuiltinHookConfiguration, event, title, entries[0].source.pausedEvents.includes(event),
				entries.map(({ hook }) => ({ hook, title: hookTitle(hook, this.formatHookLabel) })), this.editorOptions);
		});
	}

	private async runEdit(run: (isCurrent: () => boolean) => Promise<void>): Promise<void> {
		if (!this.visible || this.isDisposed || this.editing || this.sources && this.loadedSession !== this.sessionId) return;
		const { request, scopeId } = this;
		const isCurrent = () => this.visible && !this.isDisposed && request === this.request && scopeId === this.scopeId;
		this.editing = true;
		this.changed.fire();
		try { await run(isCurrent); }
		catch (error) {
			if (isCurrent() && !isCancellationError(error)) {
				this.status = { text: this.label('actionFailed', 'Could not configure Hooks: {0}', [error instanceof Error ? error.message : String(error)]), error: true };
			}
		} finally {
			this.editing = false;
			if (!this.isDisposed) this.changed.fire();
		}
	}

	private async save(id: string, sources: readonly HookSource[], write: () => Promise<unknown>): Promise<void> {
		const { sessionId, scopeId } = this;
		if (!this.visible || this.isDisposed || this.loadedSession !== sessionId || this.pendingWrite) {
			this.changed.fire();
			return;
		}
		if (sources.some(source => {
			const resource = this.resource(source);
			return resource && this.workingCopies.get(resource).some(copy => copy.isDirty);
		})) {
			this.status = { text: this.label('enablementDirty', 'Save or discard the changes to hooks.toml before changing a Hook.'), error: true };
			this.changed.fire();
			return;
		}
		this.pendingWrite = id;
		this.changed.fire();
		try {
			await write();
			await this.refresh();
		} catch (error) {
			if (!isCancellationError(error) && this.visible && !this.isDisposed) {
				await this.refresh();
				if (this.visible && !this.isDisposed && sessionId === this.sessionId && scopeId === this.scopeId) {
					const conflict = error instanceof AppServerRemoteError && (error.errorName === 'ConfigRevisionConflict' || error.errorName === 'FileSystemRevisionConflict');
					this.status = {
						error: true, text: conflict
							? this.label('enablementConflict', 'Hook configuration changed. Review the updated state before trying again.')
							: this.label('enablementFailed', 'Could not save the Hook change: {0}', [error instanceof Error ? error.message : String(error)])
					};
				}
			}
		} finally {
			this.pendingWrite = undefined;
			if (!this.isDisposed) this.changed.fire();
		}
	}

	private get countKnown(): boolean { return !!this.sources && (!this.selectedProject || this.scopeSources().length > 0); }
	private get readOnly(): string { return this.label('enablementUnavailable', 'This Hook configuration is read-only in the current session.'); }
	private eventDescription(event: HookEvent): string { return this.label(`events.${event}`, EventDescriptions[event]); }

	private hookNodeId({ hook }: HookEntry): string {
		// Hook IDs include their namespace. Escape capitals and literal wildcards so the
		// case-insensitive Settings ID filter can still address exactly this declaration.
		const id = encodeURIComponent(hook.id).replace(/%[0-9A-F]{2}|[A-Z*]/gu, part =>
			part.length === 1 ? `%${part.charCodeAt(0).toString(16)}` : part);
		return `sessions.hooks.hook.${id}`;
	}

	private hookKeywords({ source, hook }: HookEntry): readonly string[] {
		return [hookTitle(hook, this.formatHookLabel), hook.id, source.configPath, hook.program, ...hook.args, ...hook.toolNames];
	}

	private scopeSources(): readonly HookSource[] {
		const sources = this.sources ?? [];
		if (this.scopeId === 'user') return sources.filter(source => source.namespace === 'user');
		const resources = this.selectedProject?.folders.map(projectHooksResource) ?? [];
		return sources.filter(source => source.namespace !== 'user' && resources.some(resource => extUri.isEqual(this.resource(source), resource)));
	}

	private editTargets(): readonly HookConfigurationTarget[] {
		const sources = this.scopeSources();
		if (this.scopeId === 'user') {
			const target = sources[0] ?? { namespace: 'user', configPath: '' };
			return this.canEdit(target) ? [target] : [];
		}
		return (this.selectedProject?.folders ?? []).flatMap(folder => {
			const resource = projectHooksResource(folder);
			const source = sources.find(source => extUri.isEqual(this.resource(source), resource));
			const target = source ?? (this.workspace.getWorkspaceFolder(resource) ? { configPath: resource.fsPath, namespace: undefined } : undefined);
			return target && this.canEdit(target) ? [target] : [];
		});
	}

	private resource(source: HookConfigurationTarget): URI | undefined { return this.instantiation.invokeFunction(getHookConfigurationResource, source); }
	private canEdit(source: HookConfigurationTarget): boolean { return this.instantiation.invokeFunction(canEditHookConfiguration, source); }
	private label(key: string, fallback: string, parameters?: readonly (string | number)[]): string {
		return this.localization.translate('ash.settings', `hooks.${key}`, fallback, parameters === undefined ? undefined : Object.fromEntries(parameters.map((value, index) => [String(index), value])));
	}

	private readonly formatHookLabel: HookLabel = (key, fallback, parameters) => this.label(key, fallback, parameters);
}

type HookLabel = (key: string, fallback: string, parameters?: readonly (string | number)[]) => string;

function hooksSettingsHelp(): string {
	return localize({ bundle: 'ash.settings', key: 'hooks.settingsHelp' }, 'Agent Hooks\nUse Left and Right Arrow to move between the Global and Code project tabs at the top of the editor. Global Hooks apply across projects in the current user configuration. Project Hooks apply only to their project. Built-in Hooks appear in Global and start disabled. Press Enter or Space to show Hooks for the focused tab. From a scope tab, use Tab to reach Refresh at the right of the toolbar, then search and the event rows below. Press Space on an event switch to pause or resume the group in the selected scope. Individual settings are retained. Press Enter or Space on the event’s disclosure button to show or hide its Hook declarations. Press Space on a Hook switch to change that Hook’s own setting. View Built-in Configuration opens a read-only view of the current built-in Hooks. In the local Global preview, use Edit Global hooks.toml in the editor toolbar to open the configuration file. Edit Configuration opens the selected Hook file without changing it. Search filters event names, descriptions, Hook IDs, commands, and paths. Hooks require execution permission.');
}

function hookFields(source: HookSource, hook: HookDeclaration, label: HookLabel): readonly (readonly [string, string])[] {
	const state = hook.enabled && source.pausedEvents.includes(hook.event)
		? label('enabledInPausedGroup', localize2({ bundle: 'ash.settings', key: 'hooks.enabledInPausedGroup' }, 'Enabled · Group paused').original)
		: hookEnablement(hook, label);
	return [
		[label('event', localize2({ bundle: 'ash.settings', key: 'hooks.event' }, 'Event').original), eventName(hook.event)],
		[label('state', localize2({ bundle: 'ash.settings', key: 'hooks.state' }, 'State').original), state],
		hook.builtin
			? [label('origin', localize2({ bundle: 'ash.settings', key: 'hooks.origin' }, 'Source').original), label('builtIn', localize2({ bundle: 'ash.settings', key: 'hooks.builtIn' }, 'Built into Ash').original)]
			: [label('source', localize2({ bundle: 'ash.settings', key: 'hooks.source' }, 'Source file').original), source.configPath],
		[label('matcher', localize2({ bundle: 'ash.settings', key: 'hooks.matcher' }, 'Tool names').original), JSON.stringify(hook.toolNames)],
		[label('program', localize2({ bundle: 'ash.settings', key: 'hooks.program' }, 'Program').original), hook.program],
		[label('args', localize2({ bundle: 'ash.settings', key: 'hooks.args' }, 'Arguments').original), JSON.stringify(hook.args)],
	];
}

function hookTitle(hook: HookDeclaration, label: HookLabel): string {
	switch (hook.builtin) {
		case 'gitStatusOnSessionStart':
			return label('builtinGitStatus', localize2({ bundle: 'ash.settings', key: 'hooks.builtinGitStatus' }, 'Record Git status at session start').original);
		case 'gitWorktreeCheckOnStop':
			return label('builtinGitWorktreeCheck', localize2({ bundle: 'ash.settings', key: 'hooks.builtinGitWorktreeCheck' }, 'Check unstaged Git changes').original);
		case 'gitIndexCheckOnStop':
			return label('builtinGitIndexCheck', localize2({ bundle: 'ash.settings', key: 'hooks.builtinGitIndexCheck' }, 'Check staged Git changes').original);
		case undefined:
			return hook.id;
	}
}

function hookEnablement(hook: HookDeclaration, label: HookLabel): string {
	return hook.enabled ? label('enabled', localize2({ bundle: 'ash.settings', key: 'hooks.enabled' }, 'Enabled').original) : label('disabled', localize2({ bundle: 'ash.settings', key: 'hooks.disabled' }, 'Disabled').original);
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
