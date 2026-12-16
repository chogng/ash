import { SessionsSearchBox } from '../../../../browser/ui/sessionsSearchBox.js';
import { readAutomationTemplates } from './automationTemplates.js';
import { automationPlanStatus, type AutomationPlanStatus, getAutomationCatalogueMessage } from './automationCataloguePresentation.js';
import { automationRunWithLocalProgress } from './automationRunProgress.js';
import { ISessionProviderScopeService } from '../../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import { IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { ISessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { Action2, MenusRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../browser/menus.js';
import { ICustomViewService } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { SCHEDULED_CUSTOM_VIEW_ID, matchesScheduledScope, type ScheduledScope } from '../../../../../workbench/contrib/sessions/browser/automationsConstants.js';
import { automationPlanStatusLabel, automationRunStatusLabel, registerAutomationsAccessibility } from './automationsAccessibility.js';
import { addDisposableListener, getActiveElement, h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { setupLabelHover } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { buildOpenSessionLinkUri } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, autorun, autorunWithStore, derived, observableFromEvent, observableSignalFromEvent, observableValue, transaction, type IObservable, type ISettableObservable } from '../../../../../base/common/observable.js';
import { getNLSLanguage, localize, localize2 } from '../../../../../nls.js';
import { AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { writeNewChatDraftState } from '../../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../../common/chatWorkspace.js';
import { AgentWindowModeContext } from '../../../../common/contextkeys.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Severity, INotificationService, type INotificationHandle } from '../../../../../platform/notification/common/notification.js';
import { localAutomationTimeZone, type AutomationTarget, type IAutomationDescriptor, type IAutomationRun, type IAutomationSchedule } from '../../../../../workbench/services/automation/common/automation.js';
import { IAutomationService } from '../../../../../workbench/services/automation/common/automationService.js';
import { IAutomationDialogService } from '../../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { IAutomationRunner } from '../../../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { IChatSessionNavigationService } from '../../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { AbstractCustomView } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import '../media/automationsCards.css';

const statusIcons = {
	enabled: Lxicon.clockface,
	paused: Lxicon.pause,
	pending: Lxicon.clockface,
	running: Lxicon.inProgress,
	needsInput: Lxicon.warning,
	stopping: Lxicon.stopCircle,
	completed: Lxicon.passFilled,
	failed: Lxicon.errorFilled,
	stopped: Lxicon.stopCircle,
	skipped: Lxicon.issueDraft,
};

function updatePlanActions(run: Button, pause: Button, status: AutomationPlanStatus | undefined): void {
	const retry = status === 'failed';
	run.label = retry ? localize('automations.retryRun', 'Retry') : localize('automations.runNow', 'Run now');
	run.icon = retry ? Lxicon.refresh : Lxicon.play;
	pause.element.hidden = status === 'completed' || retry || status === 'running';
}

interface PlanCard {
	readonly lifetime: DisposableStore;
	readonly element: HTMLElement;
	readonly title: Button;
	readonly state: HTMLElement;
	readonly prompt: HTMLElement;
	readonly schedule: HTMLElement;
	readonly directory: HTMLElement;
	readonly detail: HTMLElement;
	readonly run: Button;
	readonly pause: Button;
	readonly remove: Button;
}

interface RunRow {
	readonly visibility: Button;
	readonly lifetime: DisposableStore;
	readonly element: HTMLElement;
	readonly mode: HTMLElement;
	readonly details: Button;
	readonly state: HTMLElement;
	readonly time: HTMLTimeElement;
	readonly text: HTMLElement;
	readonly open: Button;
	readonly stop: Button;
}

type AutomationSelection = { readonly kind: 'plan'; readonly id: string; } | { readonly kind: 'run'; readonly id: string; readonly planId?: string; };

function taskModeLabel(target: AutomationTarget): string {
	return target.session.type === 'newChat' ? localize('scheduled.chat', 'Chat') : localize('scheduled.code', 'Code');
}

function openRunLabel(run: IAutomationRun): string {
	return run.definition.target.session.type === 'newChat' ? localize('scheduled.openChat', 'Open chat') : localize('automations.openSession', 'Open session');
}

/** Keeps card identity and focus stable while provider-owned snapshots change. */
export class AutomationsCardsWidget extends Disposable {
	readonly element: HTMLElement;
	private readonly plans: HTMLElement;
	private readonly history: HTMLElement;
	private readonly search: SessionsSearchBox;
	private readonly templates: readonly Button[];
	private readonly scope = observableValue<ScheduledScope>(this, 'all');
	private readonly query = observableValue(this, '');
	private readonly filter = observableValue<'all' | AutomationPlanStatus>(this, 'all');
	private readonly cards = new Map<string, PlanCard>();
	private readonly rows = new Map<string, RunRow>();
	private readonly pending = new Set<string>();
	private readonly pendingChanged = observableValue(this, 0);
	private readonly selection = observableValue<AutomationSelection | undefined>(this, undefined);
	private readonly detailLifetime = this._register(new MutableDisposable<DisposableStore>());
	private readonly details: HTMLElement;
	private readonly attention: HTMLElement;
	private readonly attentionItems = new Map<string, Button>();
	private readonly displayPlans: IObservable<readonly IAutomationDescriptor[]>;
	private readonly displayRuns: IObservable<readonly IAutomationRun[]>;
	private returnFocus: HTMLElement | undefined;

	constructor(container: HTMLElement,
		@IAutomationService private readonly automations: IAutomationService,
		@IAutomationDialogService private readonly dialogs: IAutomationDialogService,
		@IAutomationRunner private readonly runner: IAutomationRunner,
		@IChatSessionNavigationService private readonly navigation: IChatSessionNavigationService,
		@IContextKeyService contexts: IContextKeyService,
		@IConfigurationService configuration: IConfigurationService,
		@INotificationService private readonly notifications: INotificationService,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionsListModelService private readonly listModel: ISessionsListModelService,
		@IChatWidgetService chatWidgets: IChatWidgetService,
		@ISessionProviderScopeService providerScopes: ISessionProviderScopeService,
		@ISessionsProvidersService providers: ISessionsProvidersService,
		@IOpenerService private readonly opener: IOpenerService,
	) {
		super();
		const providersChanged = observableSignalFromEvent(this, providers.onDidChangeProviders);
		this.displayPlans = derived(reader => automations.automations.read(reader).filter(plan => matchesScheduledScope(plan.target)));
		const widgetsChanged = observableSignalFromEvent(this, chatWidgets.onDidChangeWidgets);
		const scopesChanged = observableSignalFromEvent(this, providerScopes.onDidChangeScopes);
		const localProgressChanged = observableValue(this, 0);
		this._register(autorunWithStore((reader, subscriptions) => {
			widgetsChanged.read(reader);
			for (const widget of chatWidgets.getAllWidgets()) {
				if (widget.model) subscriptions.add(widget.model.onDidChange(() => localProgressChanged.set(localProgressChanged.get() + 1, undefined)));
			}
		}));
		this.displayRuns = derived(reader => {
			widgetsChanged.read(reader);
			scopesChanged.read(reader);
			localProgressChanged.read(reader);
			const runs = automations.runs.read(reader).filter(run => matchesScheduledScope(run.definition.target));
			const widgets = chatWidgets.getAllWidgets();
			if (!runs.length || !widgets.length) return runs;
			const scopes = providerScopes.getScopes();
			return runs.map(run => automationRunWithLocalProgress(run, widgets, scopes.find(scope => scope.providerId === run.providerId)));
		});
		const document = container.ownerDocument;
		this.element = h(document, 'section', { className: 'ash-automations', attributes: { 'aria-label': localize('scheduled.title', 'Scheduled') }, properties: { tabIndex: -1 } });
		this._register(contexts.createScoped(this.element)).createKey('sessionsAutomationsFocused', true);
		let retrying = false;
		const retryLoad = async (): Promise<void> => {
			if (retrying) return;
			retrying = true;
			try { await automations.refresh(); }
			catch { /* The provider reports read failures through the catalogue and history states. */ }
			finally { retrying = false; }
		};
		const catalogueNotice = this.createLoadNotice(document, retryLoad);
		const plansLabel = localize('scheduled.plans', 'Your scheduled tasks');
		const plansSection = h(document, 'section', { className: 'ash-automation-plans-section', attributes: { 'aria-label': plansLabel } });
		const plansHeader = h(document, 'div', { className: 'ash-automation-section-heading' });
		const plansHeading = h(document, 'h2', {}, plansLabel);
		const summary = h(document, 'p', { className: 'ash-automation-summary' });
		plansHeader.append(plansHeading, summary);
		const controls = h(document, 'div', { className: 'ash-automation-controls' });
		const createFilter = <T extends string>(label: string, selection: ISettableObservable<T>, items: readonly { value: T; label: string; }[]) => {
			const group = h(document, 'div', { className: 'ash-automation-filters', attributes: { role: 'group', 'aria-label': label } });
			const buttons = items.map(item => this._register(new Button(group, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: item.label,
				checked: selection.get() === item.value,
				onClick: () => selection.set(item.value, undefined),
			})));
			this._register(autorun(reader => {
				const selected = selection.read(reader);
				items.forEach((item, index) => { buttons[index]!.checked = item.value === selected; });
			}));
			return group;
		};
		const scopes = createFilter(localize('scheduled.scope', 'Task type'), this.scope, [
			{ value: 'all', label: localize('automations.all', 'All') },
			{ value: 'chat', label: localize('scheduled.chat', 'Chat') },
			{ value: 'code', label: localize('scheduled.code', 'Code') },
		]);
		const filters = createFilter(localize('scheduled.filter', 'Filter scheduled tasks'), this.filter, [
			{ value: 'all', label: localize('scheduled.anyStatus', 'Any status') },
			{ value: 'enabled', label: automationPlanStatusLabel('enabled') },
			{ value: 'running', label: automationPlanStatusLabel('running') },
			{ value: 'paused', label: automationPlanStatusLabel('paused') },
			{ value: 'completed', label: automationPlanStatusLabel('completed') },
			{ value: 'failed', label: automationPlanStatusLabel('failed') },
		]);
		const search = h(document, 'div', { className: 'ash-automation-search' });
		const searchLabel = localize('scheduled.search', 'Search scheduled tasks');
		this.search = this._register(new SessionsSearchBox(search, searchLabel));
		this._register(this.search.onDidChange(value => this.query.set(value, undefined)));
		controls.append(scopes, filters, search);
		this.plans = h(document, 'div', { className: 'ash-automation-cards' });
		const empty = h(document, 'div', { className: 'ash-automation-empty' });
		const emptyIcon = h(document, 'div', { className: 'ash-automation-empty-icon' });
		appendIcon(Lxicon.hourglass, emptyIcon);
		empty.append(emptyIcon,
			h(document, 'h3', {}, localize('scheduled.emptyTitle', 'Create your first scheduled task')),
			h(document, 'p', {}, localize('scheduled.emptyDescription', 'Set instructions and a schedule for a Chat or Code task.')));
		const templates = h(document, 'div');
		empty.append(templates);
		this.templates = this.createTemplates(templates);
		const updateTemplates = () => { templates.hidden = contexts.getValue(AgentWindowModeContext.key) !== 'code'; };
		updateTemplates();
		this._register(contexts.onDidChangeContext(event => {
			if (event.keys.has(AgentWindowModeContext.key)) updateTemplates();
		}));
		const noMatches = h(document, 'div', { className: 'ash-automation-no-matches' });
		noMatches.append(h(document, 'p', { attributes: { role: 'status' } }, localize('scheduled.noMatches', 'No scheduled tasks match your filters.')));
		this._register(new Button(noMatches, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('automations.clearFilters', 'Clear filters'),
			onClick: () => {
				this.search.value = '';
				transaction(tx => { this.scope.set('all', tx); this.query.set('', tx); this.filter.set('all', tx); });
				this.search.focus();
			},
		}));
		plansSection.append(plansHeader, controls, empty, this.plans, noMatches);
		const historySection = h(document, 'section', { className: 'ash-automation-history-section', attributes: { 'aria-label': localize('automations.history', 'Run history') } });
		const historyHeader = h(document, 'div', { className: 'ash-automation-section-heading' });
		const heading = h(document, 'h2', {}, localize('automations.history', 'Run history'));
		historyHeader.append(heading, h(document, 'p', { className: 'ash-automation-section-description' }, localize('automations.historyHint', 'Review results and pick up where your agent left off.')));
		const historyNotice = this.createLoadNotice(document, retryLoad);
		const historyEmpty = h(document, 'p', { className: 'ash-automation-empty-history' }, this.emptyHistoryLabel());
		this.history = h(document, 'div', { className: 'ash-automation-history' });
		historySection.append(historyHeader, historyNotice.element, historyEmpty, this.history);
		const overview = h(document, 'div', { className: 'ash-automation-overview' });
		const sessionVisibilityChanged = observableSignalFromEvent(this, this.listModel.onDidChange);
		const sessionCatalogChanged = observableSignalFromEvent(this, this.sessions.onDidChange);
		this.attention = h(document, 'section', { className: 'ash-automation-attention', attributes: { 'aria-label': localize('automations.attention', 'Needs attention') } });
		this.attention.append(h(document, 'h2', {}, localize('automations.attention', 'Needs attention')));
		this.details = h(document, 'section', { className: 'ash-automation-details', attributes: { 'aria-label': localize('scheduled.details', 'Scheduled task details') } });
		overview.append(this.attention, plansSection, historySection);
		this.element.append(catalogueNotice.element, overview, this.details);
		this._register(autorun(reader => {
			const selected = this.selection.read(reader);
			overview.hidden = !!selected;
			this.details.hidden = !selected;
			this.renderDetails(selected);
		}));
		this._register(addDisposableListener(this.element, 'focusin', event => {
			if (!this.element.contains(event.relatedTarget as Node) && configuration.getValue<boolean>(AccessibilityVerbositySettingId.Automations)) status(localize('scheduled.helpHint', 'Press Alt+F1 for Scheduled keyboard help.'));
		}));
		this._register(toDisposable(() => {
			for (const card of this.cards.values()) card.lifetime.dispose();
			for (const row of this.rows.values()) row.lifetime.dispose();
			for (const button of this.attentionItems.values()) button.dispose();
			this.element.remove();
		}));
		this._register(autorun(reader => {
			const allPlans = this.displayPlans.read(reader);
			const allRuns = this.displayRuns.read(reader);
			providersChanged.read(reader);
			const scope = this.scope.read(reader);
			this.element.dataset.automationKind = scope;
			const plans = scope === 'all' ? allPlans : allPlans.filter(plan => matchesScheduledScope(plan.target, scope));
			const runs = scope === 'all' ? allRuns : allRuns.filter(run => matchesScheduledScope(run.definition.target, scope));
			scopes.hidden = isWeb || (!providers.getProvider(LOCAL_AGENT_HOST_PROVIDER_ID)?.automations && scope === 'all');
			const state = automations.catalogueState.read(reader);
			const historyState = automations.historyState?.read(reader);
			this.query.read(reader);
			this.filter.read(reader);
			this.pendingChanged.read(reader);
			const canCreate = automations.availableProviders.read(reader).length > 0;
			const focused = getActiveElement(document);
			const hadPlanFocus = isHTMLElement(focused) && plansSection.contains(focused);
			for (const template of this.templates) template.enabled = canCreate;
			const historyMessage = historyState === 'error'
				? localize('automations.historyRefreshFailed', 'Could not load run history. Showing the last available history.')
				: (historyState ?? state) === 'loading' ? localize('sessions.loadingHistory', 'Loading history…') : '';
			historyNotice.update(historyMessage, historyState === 'error' && state !== 'error');
			catalogueNotice.update(getAutomationCatalogueMessage(state), state === 'error');
			plansSection.setAttribute('aria-busy', String(state === 'loading'));
			historySection.setAttribute('aria-busy', String((historyState ?? state) === 'loading'));
			empty.hidden = state !== 'ready' || allPlans.length > 0;
			controls.hidden = allPlans.length === 0 && allRuns.length === 0;
			filters.hidden = search.hidden = allPlans.length === 0;
			historySection.hidden = plans.length === 0 && runs.length === 0 && !historyMessage;
			historyEmpty.hidden = (historyState ?? state) !== 'ready' || runs.length > 0;
			const { enabled, paused, running, completed, failed } = this.updatePlans(plans, runs);
			const needsInput = runs.filter(run => run.status === 'needsInput').length;
			summary.textContent = [
				localize('automations.enabledCount', '{0} enabled', enabled),
				running && localize('automations.runningCount', '{0} running', running),
				localize('automations.pausedCount', '{0} paused', paused),
				completed && localize('automations.completedCount', '{0} completed', completed),
				failed && localize('automations.failedCount', '{0} failed', failed),
				localize('automations.inputCount', '{0} need input', needsInput),
			].filter(Boolean).join(' · ');
			summary.hidden = plans.length === 0 && runs.length === 0;
			noMatches.hidden = allPlans.length === 0 || [...this.cards.values()].some(card => !card.element.hidden);
			if (hadPlanFocus && (!focused.isConnected || focused.closest('[hidden]'))) {
				// A host refresh can remove the focused card from the current filter.
				const active = getActiveElement(document);
				if (active === focused || active === document.body) {
					this.focus();
				}
			}
			sessionVisibilityChanged.read(reader);
			sessionCatalogChanged.read(reader);
			this.updateRuns(runs);
			this.updateAttention(runs);
		}));
	}

	private createLoadNotice(document: Document, retry: () => Promise<void>) {
		const message = h(document, 'p', { attributes: { role: 'status' } });
		const element = h(document, 'div', { className: 'ash-automation-notice' }, message);
		const button = this._register(new Button(element, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('automations.retryLoad', 'Retry'),
			onClick: () => { void retry(); },
		}));
		return {
			element, update: (text: string, retryable: boolean) => {
				if (!retryable && getActiveElement(document) === button.element) this.element.focus({ preventScroll: true });
				message.textContent = text;
				button.element.hidden = !retryable;
				element.hidden = !text;
			}
		};
	}

	focus(): void {
		if (this.selection.get()) this.details.querySelector<HTMLElement>('h2')?.focus();
		else if (this.displayPlans.get().length) this.search.focus();
		else {
			const template = this.templates.find(button => button.enabled && !button.element.closest('[hidden]'));
			if (template) template.focus();
			else this.element.focus();
		}
	}

	private createTemplates(container: HTMLElement): readonly Button[] {
		const timezone = localAutomationTimeZone();
		const templates = readAutomationTemplates();
		const grid = h(container.ownerDocument, 'div', { className: 'ash-automation-templates' });
		container.append(grid);
		return templates.map(template => {
			const item = h(container.ownerDocument, 'div', { className: 'ash-automation-template' });
			grid.append(item);
			const schedule: IAutomationSchedule = { type: 'weekly', timezone, weekdays: template.weekdays, hour: template.hour, minute: 0 };
			const button = this._register(new Button(item, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: template.name,
				icon: template.icon,
				onClick: () => {
					const initialValues = { name: template.name, prompt: template.prompt, schedule: { ...schedule, timezone: localAutomationTimeZone() } };
					void this.perform('template', () => this.dialogs.showAutomationDialog({ initialValues }));
				},
			}));
			item.append(h(container.ownerDocument, 'p', {}, this.scheduleLabel(schedule, timezone)));
			return button;
		});
	}

	private updatePlans(plans: readonly IAutomationDescriptor[], runs: readonly IAutomationRun[]): Record<AutomationPlanStatus, number> {
		const counts = { enabled: 0, paused: 0, running: 0, completed: 0, failed: 0 };
		const providers = this.automations.availableProviders.get();
		const timezone = localAutomationTimeZone();
		const multipleHosts = new Set(plans.map(plan => plan.target.providerId)).size > 1;
		const query = this.query.get().trim().toLocaleLowerCase();
		const filter = this.filter.get();
		for (const [id, card] of this.cards) if (!plans.some(plan => plan.id === id)) {
			card.lifetime.dispose();
			this.cards.delete(id);
		}
		for (const plan of plans) {
			let card = this.cards.get(plan.id);
			if (!card) {
				const lifetime = new DisposableStore();
				const element = h(this.element.ownerDocument, 'article', { className: 'ash-automation-card', attributes: { 'data-automation-id': plan.id, 'aria-label': plan.name } });
				const header = h(this.element.ownerDocument, 'div', { className: 'ash-automation-card-header' });
				const heading = h(this.element.ownerDocument, 'h3');
				const state = h(this.element.ownerDocument, 'span', { className: 'ash-automation-plan-status', attributes: { role: 'img' } });
				header.append(heading, state);
				element.append(header);
				const title = lifetime.add(new Button(heading, {
					...defaultButtonStyles,
					label: plan.name,
					presentation: 'secondary',
					onClick: () => this.openDetails({ kind: 'plan', id: plan.id }),
				}));
				const prompt = h(this.element.ownerDocument, 'p', { className: 'ash-automation-prompt' });
				const schedule = h(this.element.ownerDocument, 'p', { className: 'ash-automation-schedule' });
				const directory = h(this.element.ownerDocument, 'p', { className: 'ash-automation-directory' });
				lifetime.add(setupLabelHover(directory));
				const detail = h(this.element.ownerDocument, 'p', { className: 'ash-automation-next' });
				const metadata = h(this.element.ownerDocument, 'div', { className: 'ash-automation-metadata' });
				metadata.append(detail, directory);
				element.append(schedule, prompt, metadata);
				const actions = h(this.element.ownerDocument, 'div', { className: 'ash-automation-card-actions' });
				element.append(actions);
				const run = lifetime.add(new Button(actions, {
					...defaultButtonStyles,
					label: localize('automations.runNow', 'Run now'),
					icon: Lxicon.play,
					presentation: 'secondary',
					onClick: () => {
						const current = this.automations.getAutomation(plan.id);
						if (current) void this.perform(plan.id, () => this.runner.runOnce(current).whenDispatched);
					},
				}));
				const pause = lifetime.add(new Button(actions, {
					...defaultButtonStyles,
					presentation: 'secondary',
					label: '',
					onClick: () => {
						const current = this.automations.getAutomation(plan.id);
						if (current) void this.perform(plan.id, () => this.automations.updateAutomation(plan.id, { enabled: !current.enabled }));
					},
				}));
				const remove = lifetime.add(new Button(actions, {
					...defaultButtonStyles,
					label: localize('automations.delete', 'Delete'),
					icon: Lxicon.trash,
					iconOnly: true,
					title: localize('automations.delete', 'Delete'),
					presentation: 'secondary',
					onClick: () => { void this.perform(plan.id, () => this.automations.deleteAutomation(plan.id)); },
				}));
				lifetime.add(toDisposable(() => element.remove()));
				this.plans.append(element);
				card = { lifetime, element, title, state, prompt, schedule, directory, detail, run, pause, remove };
				this.cards.set(plan.id, card);
			}
			card.title.label = plan.name;
			card.title.setTitle(plan.name);
			const host = providers.find(provider => provider.id === plan.target.providerId)?.label ?? localize('automations.hostOffline', 'Host unavailable');
			card.element.setAttribute('aria-label', multipleHosts ? localize('automations.hostedTitle', '{0} · {1}', plan.name, host) : plan.name);
			const status = automationPlanStatus(plan, runs);
			counts[status]++;
			if (card.state.dataset.status !== status) {
				card.state.dataset.status = status;
				card.state.title = automationPlanStatusLabel(status);
				card.state.setAttribute('aria-label', card.state.title);
				card.state.replaceChildren();
				appendIcon(statusIcons[status], card.state);
				updatePlanActions(card.run, card.pause, status);
			}
			card.element.dataset.enabled = String(plan.enabled);
			card.element.hidden = (filter !== 'all' && status !== filter) || ![plan.name, plan.prompt, plan.target.directory, host].some(value => value.toLocaleLowerCase().includes(query));
			card.prompt.textContent = plan.prompt;
			card.schedule.textContent = this.scheduleLabel(plan.schedule, timezone);
			const directory = multipleHosts
				? localize('automations.runsOn', 'Runs on {0} in {1}', host, plan.target.directory)
				: localize('automations.runsIn', 'Runs in {0}', plan.target.directory);
			card.directory.textContent = plan.target.session.type === 'newChat' ? taskModeLabel(plan.target)
				: localize('scheduled.modeDirectory', '{0} · {1}', taskModeLabel(plan.target), directory);
			card.detail.textContent = plan.nextRunAt === null ? localize('automations.noScheduledRun', 'No scheduled run') : localize('automations.nextRun', 'Next {0}', new Date(plan.nextRunAt).toLocaleString(getNLSLanguage()));
			card.pause.label = plan.enabled ? localize('automations.pause', 'Pause') : localize('automations.enable', 'Enable');
			const idle = !this.pending.has(plan.id);
			card.pause.enabled = idle && this.automations.canUpdateAutomation(plan.id);
			card.run.enabled = idle && this.automations.canRunAutomation(plan.id);
			card.remove.enabled = idle && this.automations.canDeleteAutomation(plan.id);
		}
		this.orderRows(this.plans, plans.map(plan => this.cards.get(plan.id)!.element));
		return counts;
	}

	private openRunConversation(run: IAutomationRun): void {
		const { sessionId, threadId, providerId } = run;
		if (!sessionId || !threadId) return;
		void this.perform(run.id, async () => {
			if (run.definition.target.session.type === 'newChat') {
				const opened = await this.opener.open(buildOpenSessionLinkUri(sessionId, threadId, 'local'));
				if (!opened) throw new Error(localize('scheduled.conversationUnavailable', 'This scheduled chat is unavailable.'));
			} else {
				await this.navigation.openConversation(sessionId, threadId, providerId);
			}
		});
	}

	private runSession(run: IAutomationRun) {
		if (!run.sessionId || run.definition.target.session.type === 'newChat') return undefined;
		return this.sessions.sessions.find(session => session.status === 'active' && session.source === 'automation'
			&& (session.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID) === run.providerId
			&& (session.backendSessionId ?? session.sessionId) === run.sessionId);
	}

	private updateRuns(runs: readonly IAutomationRun[]): void {
		const providers = this.automations.availableProviders.get();
		const multipleHosts = new Set(runs.map(run => run.providerId)).size > 1;
		for (const [id, row] of this.rows) if (!runs.some(run => run.id === id)) {
			row.lifetime.dispose();
			this.rows.delete(id);
		}
		for (const run of runs) {
			let row = this.rows.get(run.id);
			if (!row) {
				const lifetime = new DisposableStore();
				const element = h(this.element.ownerDocument, 'div', { className: 'ash-automation-run', attributes: { 'data-run-id': run.id } });
				const content = h(this.element.ownerDocument, 'div', { className: 'ash-automation-run-content' });
				const header = h(this.element.ownerDocument, 'div', { className: 'ash-automation-run-header' });
				const title = h(this.element.ownerDocument, 'h3');
				const details = lifetime.add(new Button(title, {
					...defaultButtonStyles,
					presentation: 'secondary',
					label: '',
					onClick: () => this.openDetails({ kind: 'run', id: run.id }),
				}));
				const state = h(this.element.ownerDocument, 'span', { className: 'ash-automation-run-status' });
				const metadata = h(this.element.ownerDocument, 'div', { className: 'ash-automation-run-metadata' });
				const mode = h(this.element.ownerDocument, 'span');
				const time = h(this.element.ownerDocument, 'time');
				const text = h(this.element.ownerDocument, 'p');
				header.append(title, state);
				metadata.append(mode, time);
				content.append(header, metadata, text);
				element.append(content);
				const actions = h(this.element.ownerDocument, 'div', { className: 'ash-automation-card-actions' });
				element.append(actions);
				const open = lifetime.add(new Button(actions, {
					...defaultButtonStyles,
					presentation: 'secondary',
					label: openRunLabel(run),
					onClick: () => {
						const current = this.automations.runs.get().find(item => item.id === run.id);
						if (current) this.openRunConversation(current);
					},
				}));
				const visibility = lifetime.add(new Button(actions, {
					...defaultButtonStyles,
					presentation: 'secondary',
					label: localize('sessions.list.showAutomationSession', 'Show in Sessions List'),
					onClick: () => {
						const current = this.automations.runs.get().find(item => item.id === run.id);
						const session = current && this.runSession(current);
						if (session) this.listModel.setAutomationSessionOverride(session, this.listModel.isSessionListed(session) ? 'hide' : 'show');
					},
				}));
				const stop = lifetime.add(new Button(actions, {
					...defaultButtonStyles,
					presentation: 'secondary',
					label: localize('automations.stopRun', 'Stop run'),
					onClick: () => {
						const current = this.automations.runs.get().find(item => item.id === run.id);
						if (current) void this.perform(run.id, () => this.automations.stopRun(current));
					},
				}));
				lifetime.add(toDisposable(() => element.remove()));
				this.history.append(element);
				row = { lifetime, element, mode, details, state, time, text, open, stop, visibility };
				this.rows.set(run.id, row);
			}
			const host = providers.find(provider => provider.id === run.providerId)?.label ?? localize('automations.hostOffline', 'Host unavailable');
			const title = multipleHosts ? localize('automations.hostedTitle', '{0} · {1}', run.definition.name, host) : run.definition.name;
			row.details.label = title;
			row.details.element.setAttribute('aria-label', localize('automations.viewRun', 'View run: {0}', title));
			row.details.setTitle(title);
			row.mode.textContent = taskModeLabel(run.definition.target);
			if (row.element.dataset.status !== run.status) {
				row.element.dataset.status = run.status;
				row.state.replaceChildren();
				appendIcon(statusIcons[run.status], row.state);
				row.state.append(automationRunStatusLabel(run.status));
			}
			row.time.dateTime = new Date(run.scheduledAt).toISOString();
			row.time.textContent = new Date(run.scheduledAt).toLocaleString(getNLSLanguage());
			row.text.textContent = run.message ?? '';
			row.text.hidden = !run.message;
			row.open.label = openRunLabel(run);
			row.open.element.hidden = !run.sessionId || !run.threadId;
			const session = this.runSession(run);
			row.visibility.element.hidden = !session;
			row.visibility.label = session && this.listModel.isSessionListed(session)
				? localize('sessions.list.hideAutomationSession', 'Hide from Sessions List')
				: localize('sessions.list.showAutomationSession', 'Show in Sessions List');
			row.stop.element.hidden = !this.automations.canStopRun(run);
			row.stop.enabled = row.open.enabled = !this.pending.has(run.id);
		}
		this.orderRows(this.history, runs.map(run => this.rows.get(run.id)!.element));
	}

	private updateAttention(runs: readonly IAutomationRun[]): void {
		const latest = new Set<string>();
		const items = runs.filter(run => {
			const first = !latest.has(run.automationId);
			latest.add(run.automationId);
			return run.status === 'needsInput' || first && run.status === 'failed';
		});
		for (const [id, button] of this.attentionItems) if (!items.some(run => run.id === id)) {
			button.dispose();
			this.attentionItems.delete(id);
		}
		for (const run of items) {
			let button = this.attentionItems.get(run.id);
			if (!button) {
				button = new Button(this.attention, {
					...defaultButtonStyles,
					presentation: 'secondary',
					label: '',
					onClick: () => this.openDetails({ kind: 'run', id: run.id }),
				});
				this.attentionItems.set(run.id, button);
			}
			button.label = localize('automations.attentionItem', '{0} · {1}', run.definition.name, automationRunStatusLabel(run.status));
		}
		this.attention.hidden = items.length === 0;
	}

	public showRun(runId: string | undefined): void {
		if (runId) {
			this.openDetails({ kind: 'run', id: runId });
		} else {
			this.selection.set(undefined, undefined);
		}
	}

	private openDetails(selection: AutomationSelection): void {
		const focused = getActiveElement(this.element.ownerDocument);
		if (!this.selection.get() && isHTMLElement(focused)) this.returnFocus = focused;
		this.selection.set(selection, undefined);
		this.focus();
	}

	private renderDetails(selected: AutomationSelection | undefined): void {
		this.detailLifetime.clear();
		this.details.replaceChildren();
		if (!selected) return;
		const lifetime = new DisposableStore();
		this.detailLifetime.value = lifetime;
		const document = this.element.ownerDocument;
		const backToTask = selected.kind === 'run' && selected.planId;
		lifetime.add(new Button(this.details, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: backToTask ? localize('scheduled.backToTask', 'Back to scheduled task') : localize('scheduled.backToList', 'Back to scheduled tasks'),
			onClick: () => {
				if (selected.kind === 'run' && selected.planId) this.openDetails({ kind: 'plan', id: selected.planId });
				else {
					this.selection.set(undefined, undefined);
					if (this.returnFocus?.isConnected) this.returnFocus.focus();
					if (!this.returnFocus || getActiveElement(document) !== this.returnFocus) this.focus();
				}
			},
		}));
		const header = h(document, 'div', { className: 'ash-automation-section-heading' });
		const heading = h(document, 'h2', { properties: { tabIndex: -1 } });
		const state = h(document, 'span', { className: 'ash-automation-state' });
		header.append(heading, state);
		const actions = h(document, 'div', { className: 'ash-automation-card-actions' });
		const facts = h(document, 'dl', { className: 'ash-automation-facts' });
		const prompt = h(document, 'p', { className: 'ash-automation-prompt' });
		const notice = h(document, 'p', { className: 'ash-automation-notice', attributes: { role: 'status' } });
		this.details.append(header, actions, notice, facts, h(document, 'h3', {}, localize('automations.instructions', 'Instructions')), prompt);
		const fact = (label: string): HTMLElement => {
			const value = h(document, 'dd');
			const group = h(document, 'div');
			group.append(h(document, 'dt', {}, label), value);
			facts.append(group);
			return value;
		};
		const directory = fact(localize('automations.directory', 'Directory'));
		const schedule = fact(localize('automations.schedule', 'Schedule'));
		const revision = fact(localize('automations.version', 'Task version'));
		const mode = fact(localize('scheduled.scope', 'Task type'));
		const updateTarget = (target: AutomationTarget | undefined) => {
			mode.textContent = target ? taskModeLabel(target) : '';
			directory.parentElement!.hidden = !target || target.session.type === 'newChat';
			directory.textContent = target?.directory ?? '';
		};
		if (selected.kind === 'plan') {
			const next = fact(localize('automations.nextRunHeading', 'Next run'));
			const host = fact(localize('automations.provider', 'Run on'));
			const edit = lifetime.add(new Button(actions, {
				...defaultButtonStyles,
				label: localize('scheduled.edit', 'Edit scheduled task'),
				presentation: 'secondary',
				onClick: () => {
					const plan = this.automations.getAutomation(selected.id);
					if (plan) void this.perform('edit:' + plan.id, () => this.dialogs.showAutomationDialog({ existing: plan }));
				},
			}));
			const run = lifetime.add(new Button(actions, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('automations.runNow', 'Run now'),
				icon: Lxicon.play,
				onClick: () => {
					const plan = this.automations.getAutomation(selected.id);
					if (plan) void this.perform(plan.id, () => this.runner.runOnce(plan).whenDispatched);
				},
			}));
			const duplicate = lifetime.add(new Button(actions, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('automations.duplicate', 'Duplicate'),
				onClick: () => {
					const plan = this.automations.getAutomation(selected.id);
					if (plan) void this.perform('duplicate:' + plan.id, () => this.dialogs.showAutomationDialog({
						initialValues: {
							name: localize('automations.copyName', '{0} copy', plan.name), prompt: plan.prompt, target: plan.target, schedule: plan.schedule, enabled: false
						}
					}));
				},
			}));
			const pause = lifetime.add(new Button(actions, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: '',
				onClick: () => {
					const plan = this.automations.getAutomation(selected.id);
					if (plan) void this.perform(plan.id, () => this.automations.updateAutomation(plan.id, { enabled: !plan.enabled }));
				},
			}));
			this.details.append(h(document, 'p', { className: 'ash-automation-section-description' }, localize('automations.executionRules', 'Closing this window keeps enabled schedules on their host. The device must be awake and the host running. Missed recurring runs and overlapping runs are skipped; a missed one-time task runs after recovery.')));
			this.details.append(h(document, 'h3', {}, localize('automations.history', 'Run history')));
			const history = h(document, 'div', { className: 'ash-automation-detail-history' });
			const empty = h(document, 'p', {}, this.emptyHistoryLabel());
			this.details.append(history, empty);
			const links = new Map<string, Button>();
			lifetime.add(toDisposable(() => { for (const button of links.values()) button.dispose(); }));
			lifetime.add(autorun(reader => {
				const plan = this.automations.automations.read(reader).find(plan => plan.id === selected.id);
				this.pendingChanged.read(reader);
				const runs = this.displayRuns.read(reader).filter(run => run.automationId === selected.id);
				const providers = this.automations.availableProviders.read(reader);
				heading.textContent = plan?.name ?? localize('automations.deleted', 'Deleted task');
				const status = plan && automationPlanStatus(plan, runs);
				state.textContent = status ? automationPlanStatusLabel(status) : '';
				prompt.textContent = plan?.prompt ?? '';
				updateTarget(plan?.target);
				schedule.textContent = plan ? this.scheduleLabel(plan.schedule) : '';
				revision.textContent = plan ? String(plan.revision) : '';
				next.textContent = plan?.nextRunAt ? new Date(plan.nextRunAt).toLocaleString(getNLSLanguage()) : localize('automations.noScheduledRun', 'No scheduled run');
				const provider = providers.find(provider => provider.id === plan?.target.providerId);
				host.textContent = provider?.label ?? localize('automations.hostOffline', 'Host unavailable');
				edit.enabled = !plan?.kind && this.automations.canUpdateAutomation(selected.id) && !this.pending.has('edit:' + selected.id);
				run.enabled = this.automations.canRunAutomation(selected.id) && !this.pending.has(selected.id);
				duplicate.enabled = !plan?.kind && !!provider && !this.pending.has('duplicate:' + selected.id);
				pause.label = plan?.enabled ? localize('automations.pause', 'Pause') : localize('automations.enable', 'Enable');
				updatePlanActions(run, pause, status);
				pause.enabled = this.automations.canUpdateAutomation(selected.id) && !this.pending.has(selected.id);
				notice.textContent = runs.some(run => !['completed', 'failed', 'stopped', 'skipped'].includes(run.status))
					? localize('automations.alreadyRunning', 'This task has an unfinished run. Open its details to review it or stop it before starting another run.') : '';
				notice.hidden = !notice.textContent;
				empty.hidden = runs.length > 0;
				for (const [id, button] of links) if (!runs.some(run => run.id === id)) { button.dispose(); links.delete(id); }
				for (const item of runs) {
					let button = links.get(item.id);
					if (!button) {
						button = new Button(history, {
							...defaultButtonStyles,
							presentation: 'secondary',
							label: '',
							onClick: () => this.openDetails({ kind: 'run', id: item.id, planId: selected.id }),
						});
						links.set(item.id, button);
					}
					button.label = localize('automations.runLink', '{0} · {1} · Version {2}', new Date(item.scheduledAt).toLocaleString(getNLSLanguage()), automationRunStatusLabel(item.status), item.revision);
				}
				this.orderRows(history, runs.map(run => links.get(run.id)!.element));
			}));
		} else {
			const scheduled = fact(localize('automations.scheduledTime', 'Scheduled time'));
			const started = fact(localize('automations.startedTime', 'Started'));
			const finished = fact(localize('automations.finishedTime', 'Finished'));
			const output = h(document, 'pre', { className: 'ash-automation-result', properties: { tabIndex: 0 } });
			const files = h(document, 'ul', { className: 'ash-automation-result-files' });
			const resultState = h(document, 'p', { attributes: { role: 'status' } });
			this.details.append(h(document, 'h3', {}, localize('automations.result', 'Result')), resultState, output);
			const filesHeading = h(document, 'h3', {}, localize('automations.changedFiles', 'Changed files'));
			this.details.append(filesHeading, files);
			let resultKey = '';
			let generation = 0;
			lifetime.add(toDisposable(() => { generation++; }));
			const load = async (run: IAutomationRun): Promise<void> => {
				const current = ++generation;
				resultState.textContent = localize('automations.loadingResult', 'Loading result…');
				resultState.hidden = false;
				output.textContent = '';
				files.replaceChildren();
				try {
					const result = await this.automations.readRunResult(run);
					if (current !== generation) return;
					output.textContent = result.output;
					resultState.textContent = result.output ? '' : localize('automations.noResult', 'No final response has been recorded for this run.');
					resultState.hidden = !!result.output;
					if (run.definition.target.session.type === 'newChat') return;
					if (result.files === undefined) files.append(h(document, 'li', {}, localize('automations.filesUnavailable', 'File changes could not be loaded. Refresh the result to try again.')));
					else if (!result.files.length) files.append(h(document, 'li', {}, localize('automations.noFiles', 'No recorded file changes.')));
					else for (const file of result.files) files.append(h(document, 'li', {}, localize('automations.fileSummary', '{0} · +{1} −{2}', file.path, file.additions, file.deletions)));
				} catch (error) {
					if (current === generation) resultState.textContent = localize('automations.resultFailed', 'Could not load the result: {0}', error instanceof Error ? error.message : String(error));
				}
			};
			const refresh = lifetime.add(new Button(actions, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('automations.refreshResult', 'Refresh result'),
				onClick: () => { const run = this.automations.runs.get().find(run => run.id === selected.id); if (run) void load(run); },
			}));
			const open = lifetime.add(new Button(actions, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: '',
				onClick: () => {
					const run = this.automations.runs.get().find(run => run.id === selected.id);
					if (run) this.openRunConversation(run);
				},
			}));
			const stop = lifetime.add(new Button(actions, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('automations.stopRun', 'Stop run'),
				onClick: () => { const run = this.automations.runs.get().find(run => run.id === selected.id); if (run) void this.perform(run.id, () => this.automations.stopRun(run)); },
			}));
			const retry = lifetime.add(new Button(actions, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('automations.runCurrentVersion', 'Run current version'),
				onClick: () => {
					const run = this.automations.runs.get().find(run => run.id === selected.id);
					const plan = run && this.automations.getAutomation(run.automationId);
					if (plan) void this.perform(plan.id, () => this.runner.runOnce(plan).whenDispatched);
				},
			}));
			lifetime.add(autorun(reader => {
				const run = this.automations.runs.read(reader).find(run => run.id === selected.id);
				const displayRun = this.displayRuns.read(reader).find(run => run.id === selected.id);
				this.automations.availableProviders.read(reader);
				this.automations.automations.read(reader);
				this.pendingChanged.read(reader);
				heading.textContent = run?.definition.name ?? localize('automations.runUnavailable', 'Run unavailable');
				state.textContent = displayRun ? automationRunStatusLabel(displayRun.status) : '';
				prompt.textContent = run?.definition.prompt ?? '';
				updateTarget(run?.definition.target);
				schedule.textContent = run ? this.scheduleLabel(run.definition.schedule) : '';
				revision.textContent = run ? String(run.revision) : '';
				const time = (value: number | null | undefined) => value == null ? '—' : new Date(value).toLocaleString(getNLSLanguage());
				scheduled.textContent = time(run?.scheduledAt);
				started.textContent = time(run?.startedAt);
				finished.textContent = time(run?.finishedAt);
				notice.textContent = displayRun?.message ?? (displayRun?.status === 'needsInput' ? localize('automations.inputNeeded', 'This run is waiting for your input. Open the run to review the request and respond.') : '');
				notice.hidden = !notice.textContent;
				filesHeading.hidden = files.hidden = !run || run.definition.target.session.type === 'newChat';
				open.label = run ? openRunLabel(run) : '';
				open.hidden = !run?.sessionId || !run.threadId;
				stop.hidden = !run || !this.automations.canStopRun(run);
				stop.enabled = open.enabled = !this.pending.has(selected.id);
				retry.hidden = !run || !['completed', 'failed', 'stopped', 'skipped'].includes(run.status);
				retry.enabled = !!run && this.automations.canRunAutomation(run.automationId) && !this.pending.has(run.automationId);
				refresh.enabled = !!run && this.automations.canCreateAutomation(run.providerId);
				const key = run ? `${run.id}:${run.status}:${run.turnId}:${run.finishedAt}` : '';
				if (run && key !== resultKey) { resultKey = key; void load(run); }
				else if (!run) {
					generation++;
					resultKey = '';
					output.textContent = resultState.textContent = '';
					files.replaceChildren();
				}
			}));
		}
	}

	private emptyHistoryLabel(): string {
		return localize('scheduled.emptyHistory', 'No runs yet. Run a task now or wait for its next scheduled time.');
	}

	private scheduleLabel(schedule: IAutomationSchedule, localZone = localAutomationTimeZone()): string {
		const label = this.frequencyLabel(schedule, localZone);
		if (!('range' in schedule) || !schedule.range) return label;
		const { startsOn, endsOn } = schedule.range;
		if (startsOn && endsOn) return localize('automations.rangeLabel', '{0} · {1} – {2}', label, startsOn, endsOn);
		if (startsOn) return localize('automations.startLabel', '{0} · From {1}', label, startsOn);
		return endsOn ? localize('automations.endLabel', '{0} · Through {1}', label, endsOn) : label;
	}

	private frequencyLabel(schedule: IAutomationSchedule, localZone: string): string {
		switch (schedule.type) {
			case 'manual': return localize('automations.manual', 'Manual');
			case 'once': return localize('automations.scheduleOnce', 'Once · {0}', new Date(schedule.at).toLocaleString(getNLSLanguage()));
			case 'interval': return schedule.minutes === 60 ? localize('automations.hourly', 'Hourly')
				: schedule.minutes % 60 === 0 ? localize('automations.scheduleHours', 'Every {0} hours', schedule.minutes / 60)
					: localize('automations.scheduleInterval', 'Every {0} minutes', schedule.minutes);
			case 'monthly':
			case 'weekly': {
				const days = [localize('automations.mon', 'Mon'), localize('automations.tue', 'Tue'), localize('automations.wed', 'Wed'), localize('automations.thu', 'Thu'), localize('automations.fri', 'Fri'), localize('automations.sat', 'Sat'), localize('automations.sun', 'Sun')];
				const dayLabel = schedule.type === 'monthly' ? localize('automations.scheduleMonthly', 'Monthly on day {0}', schedule.day)
					: schedule.weekdays.length === 7 ? localize('automations.everyDay', 'Every day')
						: schedule.weekdays.length === 5 && [1, 2, 3, 4, 5].every(day => schedule.weekdays.includes(day)) ? localize('automations.weekdays', 'Weekdays')
							: schedule.weekdays.map(day => days[day - 1]).join(', ');
				const label = localize('automations.scheduleWeekly', '{0} · {1}:{2}', dayLabel, String(schedule.hour).padStart(2, '0'), String(schedule.minute).padStart(2, '0'));
				return schedule.timezone === localZone ? label : localize('automations.scheduleWithZone', '{0} ({1})', label, schedule.timezone);
			}
		}
	}

	private orderRows(parent: HTMLElement, rows: readonly HTMLElement[]): void {
		const focused = getActiveElement(parent.ownerDocument);
		const retainFocus = isHTMLElement(focused) && parent.contains(focused);
		for (const [index, row] of rows.entries()) {
			if (parent.children[index] !== row) parent.insertBefore(row, parent.children[index] ?? null);
		}
		if (retainFocus && getActiveElement(parent.ownerDocument) !== focused) focused.focus({ preventScroll: true });
	}

	private async perform(id: string, operation: () => Promise<unknown>): Promise<void> {
		if (this.pending.has(id)) return;
		const document = this.element.ownerDocument;
		const focused = getActiveElement(document);
		const restoreFocus = isHTMLElement(focused) && this.element.contains(focused);
		this.pending.add(id);
		this.pendingChanged.set(this.pendingChanged.get() + 1, undefined);
		try { await operation(); }
		catch (error) { if (!this.isDisposed) this.notifications.error(String(error)); }
		finally {
			this.pending.delete(id);
			this.pendingChanged.set(this.pendingChanged.get() + 1, undefined);
			if (!this.isDisposed) {
				// Disabling an in-flight action can blur its button. Restore only if the user has not moved elsewhere.
				if (restoreFocus && getActiveElement(document) === document.body) {
					if (focused.isConnected) focused.focus({ preventScroll: true });
					if (getActiveElement(document) === document.body) this.focus();
				}
			}
		}
	}
}

export class AutomationsCustomView extends AbstractCustomView {
	readonly title;
	override readonly description;
	private widget: AutomationsCardsWidget | undefined;

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICustomViewService private readonly views: ICustomViewService,
	) {
		super();
		this.title = constObservable(localize('scheduled.title', 'Scheduled'));
		this.description = constObservable(localize('scheduled.description', 'Manage Chat and Code tasks and review their run history.'));
	}

	render(container: HTMLElement): void {
		const widget = this._register(this.instantiation.createInstance(AutomationsCardsWidget, container));
		this.widget = widget;
		container.append(widget.element);
		this._register(autorun(reader => {
			const opening = this.views.activeCustomViewOpen.read(reader);
			if (opening?.descriptor.id === SCHEDULED_CUSTOM_VIEW_ID) {
				widget.showRun(opening.state);
			}
		}));
	}

	layout(_width: number, _height: number): void { }

	override focus(): void {
		this.widget?.focus();
	}
}


export class AutomationsCustomViewContribution extends Disposable {
	static readonly ID = 'sessions.contrib.automationsCustomView';

	constructor(
		@ICustomViewService views: ICustomViewService,
		@ISessionsProvidersService providers: ISessionsProvidersService,
		@IAutomationService automations: IAutomationService,
		@IContextKeyService contexts: IContextKeyService,
		@IConfigurationService configuration: IConfigurationService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		const registrations = this._register(new MutableDisposable<DisposableStore>());
		const changed = observableSignalFromEvent(this, providers.onDidChangeProviders);
		const available = contexts.createKey<boolean>('sessions.scheduledAvailable', false);
		const selected = contexts.createKey<boolean>('sessions.activity.scheduledSelected', false);
		const canCreate = contexts.createKey<boolean>('sessions.scheduledCanCreate', false);
		this._register(toDisposable(() => {
			available.reset();
			canCreate.reset();
			selected.reset();
		}));
		const windowMode = observableFromEvent(this, contexts.onDidChangeContext, () => contexts.getValue(AgentWindowModeContext.key));
		this._register(autorun(reader => {
			const mode = windowMode.read(reader);
			const hosts = automations.availableProviders.read(reader);
			canCreate.set(mode === 'chat'
				? !isWeb && hosts.some(provider => provider.id === LOCAL_AGENT_HOST_PROVIDER_ID && provider.supportsChatSchedules)
				: mode === 'code' && hosts.length > 0);
			selected.set(views.activeCustomView.read(reader)?.id === SCHEDULED_CUSTOM_VIEW_ID);
		}));
		const previous = new Map<string, IAutomationRun['status']>();
		const knownProviders = new Set<string>();
		const notices = new Map<string, INotificationHandle>();
		this._register(toDisposable(() => { for (const notice of notices.values()) notice.close(); }));
		this._register(autorun(reader => {
			const runs = automations.runs.read(reader);
			changed.read(reader);
			// A disconnected host must not suppress notifications from another healthy host.
			const ready = new Set(providers.getProviders().filter(provider => provider.automations
				&& provider.automations.catalogueState.read(reader) === 'ready'
				&& (provider.automations.historyState?.read(reader) ?? 'ready') === 'ready').map(provider => provider.id));
			for (const [id, notice] of notices) {
				if (!runs.some(run => run.id === id)) { notice.close(); notices.delete(id); }
			}
			for (const id of previous.keys()) if (!runs.some(run => run.id === id)) previous.delete(id);
			for (const run of runs) {
				if (!matchesScheduledScope(run.definition.target)) continue;
				if (!ready.has(run.providerId) || previous.get(run.id) === run.status) continue;
				previous.set(run.id, run.status);
				notices.get(run.id)?.close();
				notices.delete(run.id);
				// The first history snapshot stays in the page; later status changes produce a toast once.
				if (!knownProviders.has(run.providerId)) continue;
				const severity = run.status === 'failed' && configuration.getValue<boolean>('sessions.automations.notifyOnFailure') !== false ? Severity.Error
					: run.status === 'needsInput' ? Severity.Warning
						: run.status === 'completed' && configuration.getValue<boolean>('sessions.automations.notifyOnSuccess') === true ? Severity.Info : undefined;
				if (severity === undefined) continue;
				const status = run.message ?? automationRunStatusLabel(run.status);
				const message = localize('scheduled.runFailed', 'Scheduled task {0}: {1}', run.definition.name, status);
				const notice = notifications.notify({
					severity, message, actions: {
						primary: [{
							tooltip: '',
							enabled: true,
							id: 'sessions.automations.viewResult', label: localize('automations.viewResult', 'View result'),
							run: () => {
								if (!available.get()) return;
								views.showCustomView(SCHEDULED_CUSTOM_VIEW_ID, { state: run.id });
							}
						}]
					}
				});
				notices.set(run.id, notice);
			}
			for (const provider of ready) knownProviders.add(provider);
		}));
		this._register(autorun(reader => {
			changed.read(reader);
			const supported = providers.getProviders().some(provider => provider.automations !== undefined);
			available.set(supported);
			if (!supported) {
				registrations.clear();
				return;
			}
			if (registrations.value) return;
			const lifetime = new DisposableStore();
			registrations.value = lifetime;
			lifetime.add(views.registerCustomView({
				id: SCHEDULED_CUSTOM_VIEW_ID,
				ctor: new SyncDescriptor(AutomationsCustomView),
				layout: 'catalog',
				actions: { menuId: Menus.CustomViewScheduled, primaryActionId: `submenu.${Menus.ScheduledNewTask.id}` }
			}));
			lifetime.add(registerAutomationsAccessibility());
			lifetime.add(MenusRegistry.appendMenuItem(Menus.CustomViewScheduled, {
				title: localize2('scheduled.new', 'New task'),
				submenu: Menus.ScheduledNewTask, group: 'navigation', order: 1,
			}));
			lifetime.add(registerAction2(class CreateScheduledTaskWithAsh extends Action2 {
				constructor() {
					super({
						id: 'sessionsView.createScheduledTaskWithAsh',
						title: localize2('scheduled.createWithAsh', 'Create with Ash'),
						icon: Lxicon.chat,
						precondition: ContextKeyExpr.has('sessions.scheduledCanCreate'),
						menu: { id: Menus.ScheduledNewTask, group: 'navigation', order: 1 }
					});
				}
				override async run(accessor: ServicesAccessor): Promise<void> {
					if (!canCreate.get()) return;
					const sessions = accessor.get(ISessionsService);
					const layout = accessor.get(IAgentWorkbenchLayoutService);
					const prompt = localize('scheduled.createPrompt', 'Help me create a scheduled task. Ask what it should do and when it should run.');
					if (windowMode.get() === 'chat') {
						const storage = accessor.get(IStorageService);
						sessions.openChatDraft(undefined, id => writeNewChatDraftState(storage, { text: prompt, contexts: [] }, `ash-chat:untitled:${id}`));
						const draft = sessions.chatSelection.get();
						await accessor.get(ICommandService).executeCommand(SHOW_ASH_CHAT_COMMAND);
						if (windowMode.get() === 'chat' && sessions.chatSelection.get() === draft) layout.hidePart('editor');
						return;
					}
					sessions.openNewSession(localize('scheduled.new', 'New task'));
					layout.hidePart('editor');
					accessor.get(IChatSessionNavigationService).appendToActiveDraft(prompt);
				}
			}));
			lifetime.add(registerAction2(class NewScheduledTask extends Action2 {
				constructor() {
					super({
						id: 'sessionsView.newScheduledTask',
						title: localize2('scheduled.manual', 'Set up manually'),
						icon: Lxicon.edit,
						precondition: ContextKeyExpr.has('sessions.scheduledCanCreate'),
						menu: { id: Menus.ScheduledNewTask, group: 'navigation', order: 2 }
					});
				}
				override async run(accessor: ServicesAccessor): Promise<void> {
					if (!canCreate.get()) return;
					const chat = windowMode.get() === 'chat';
					await accessor.get(IAutomationDialogService).showAutomationDialog(chat ? { sessionKind: 'chat' } : {});
				}
			}));
		}));
	}
}
