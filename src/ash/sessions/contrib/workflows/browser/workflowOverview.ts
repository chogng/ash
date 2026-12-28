import { IAutomationService } from '../../../../workbench/services/automation/common/automationService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { automationRunStatusLabel } from '../../sessions/browser/views/automationsAccessibility.js';
import { h } from '../../../../base/browser/dom.js';
import { Button, type IButtonOptions } from '../../../../base/browser/ui/button/button.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived } from '../../../../base/common/observable.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { needsDecision, reportTemplate, stepActionLabel, stepRoute, stepStatus, verificationLines, workflowPrUrl } from './workflowSteps.js';
import { workflowScheduleLabel } from './workflowSchedule.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { getAgentWindowMode } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IProjectService, type ProjectSummary } from '../../../../platform/projects/common/projectService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { WorkflowActivity, WorkflowRecord } from '../../../../platform/workflows/common/workflowService.js';
import { ViewPane, type IViewPaneOptions } from '../../../../workbench/browser/parts/views/viewPane.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { ISymphonyService } from '../../symphony/browser/symphonyService.js';
import { dispatchRoutes, WorkflowActions } from './workflowActions.js';
import { IWorkflowCatalog, mainWorkflow } from './workflowCatalog.js';
import { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';
import { canAccept, sameTarget, taskGroups, workflowTask, type WorkflowTask } from './workflowTasks.js';
import './workflowOverview.css';

export class WorkflowOverview extends ViewPane {
	private readonly visibleResources = this._register(new DisposableStore());
	private readonly rows = this._register(new DisposableStore());
	private readonly actions: WorkflowActions;
	private readonly body: HTMLElement;
	private snapshot: string | undefined;

	constructor(parent: HTMLElement, options: IViewPaneOptions,
		@IInstantiationService services: IInstantiationService,
		@IWorkflowCatalog private readonly catalog: IWorkflowCatalog,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IOpenerService private readonly opener: IOpenerService,
		@IAgentWindowService window: IAgentWindowService,
		@IAutomationService private readonly schedules: IAutomationService,
		@ITeamsManagementService private readonly teams: ITeamsManagementService,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@IProjectService projects: IProjectService,
		@IContextKeyService contextKeys: IContextKeyService,
		@ISymphonyService symphony: ISymphonyService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super(parent, options);
		this.actions = services.createInstance(WorkflowActions);
		const scroll = this._register(new ScrollableElement(this.contentElement, { direction: 'vertical', tabIndex: -1 }));
		scroll.element.classList.add('ash-workflow-scroll');
		this.body = scroll.contentElement;
		this.body.classList.add('ash-workflow-overview');
		const active = derived(reader => mainWorkflow(catalog.records.read(reader), window.conversationBrowserContext.read(reader)?.thread));
		const watch = (visible: boolean) => {
			const resources = this.visibleResources;
			resources.clear();
			if (!visible) return;
			const selection = resources.add(new DisposableStore());
			resources.add(autorun(reader => {
				const record = active.read(reader);
				selection.clear();
				if (!record) {
					this.snapshot = undefined;
					this.rows.clear();
					this.body.replaceChildren();
					return;
				}
				const frame = selection.add(new DisposableStore());
				let summaries: readonly ProjectSummary[] = [];
				const refresh = () => {
					if (frame.isDisposed) return;
					const issues = symphony.state.get().conversations;
					const tasks = record.definition.targets.map(target => workflowTask(target, id => sessions.getSession(id), issues));
					const activity = catalog.activity.get();
					this.render(record, summaries, tasks, activity?.workflowId === record.workflowId ? activity : undefined);
				};
				frame.add(autorun(reader => {
					catalog.activity.read(reader);
					this.teams.teams.read(reader);
					this.schedules.availableProviders.read(reader);
					this.schedules.automations.read(reader);
					this.schedules.runs.read(reader);
					refresh();
				}));
				let generation = 0;
				const loadProjects = async () => {
					const revision = ++generation;
					const result = await projects.list(getAgentWindowMode(contextKeys));
					if (!frame.isDisposed && generation === revision) {
						summaries = result;
						refresh();
					}
				};
				const report = (error: Error) => { if (!frame.isDisposed) notifications.error(error); };
				if (catalog.tasks?.step) void this.teams.refresh().catch(report);
				if (record.definition.projectIds.length) {
					frame.add(projects.onDidChange(() => { void loadProjects().catch(report); }));
					void loadProjects().catch(report);
				}
				const ids = record.definition.targets.flatMap(target => target.type === 'session' ? [target.sessionId] : []);
				if (ids.length) {
					frame.add(sessions.onDidChangeSessions(refresh));
					void sessions.resolveSessions?.(ids).then(refresh, report);
				}
				if (record.definition.targets.some(target => target.type === 'issue') && symphony.available) {
					frame.add(symphony.watch());
					frame.add(autorun(reader => { symphony.state.read(reader); refresh(); }));
				}
				refresh();
			}));
		};
		this._register(this.onDidChangeBodyVisibility(watch));
		watch(this.isBodyVisible());
	}

	private render(record: WorkflowRecord, projects: readonly ProjectSummary[], tasks: readonly WorkflowTask[], activity?: WorkflowActivity): void {
		const { name, goal, projectIds } = record.definition;
		const names = projectIds.map(id => projects.find(project => project.id === id && !project.archived)?.name ?? id);
		// Symphony publishes fresh snapshots while polling. Keep keyboard focus and scroll on unchanged rows.
		const canSchedule = this.schedules.availableProviders.get().some(host => host.id === LOCAL_AGENT_HOST_PROVIDER_ID && host.supportsWorkflowSchedules);
		const plans = this.schedules.automations.get().flatMap(plan => {
			const session = plan.target.session;
			if (plan.target.providerId !== LOCAL_AGENT_HOST_PROVIDER_ID || session.type !== 'workflow' || session.workflowId !== record.workflowId) return [];
			const last = this.schedules.runs.get().find(run => run.automationId === plan.id && run.providerId === plan.target.providerId);
			const next = !plan.enabled ? localize('workflow.planPaused', 'Schedule paused') : plan.nextRunAt ?
				localize('workflow.next', 'Next {0}', new Date(plan.nextRunAt).toLocaleString(getNLSLanguage())) : undefined;
			const status = last && automationRunStatusLabel(last.status, !!last.workflowTarget);
			return { id: plan.id, name: plan.name, detail: [workflowScheduleLabel(session.destination), status, next].filter(Boolean).join(' · ') };
		});
		const steps = [...activity?.steps ?? []].sort((a, b) => Number(needsDecision(b)) - Number(needsDecision(a)));
		const routes = steps.map(({ rule }) => {
			const id = rule.destination.type !== 'append' && rule.destination.projectId;
			const projectName = id && projects.find(project => project.id === id)?.name;
			return [projectName, stepRoute(rule, this.teams.teams.get())].filter(Boolean).join(' · ');
		});
		const snapshot = JSON.stringify([record.workflowId, record.revision, names, tasks, activity?.proposals, activity?.pending, steps, routes, canSchedule, plans]);
		if (snapshot === this.snapshot) return;
		this.snapshot = snapshot;
		const document = this.body.ownerDocument;
		const focused = this.body.querySelector<HTMLElement>(':focus')?.dataset.workflowControl;
		this.rows.clear();
		this.body.replaceChildren();
		const button = (parent: HTMLElement, key: string, options: IButtonOptions, run: () => Promise<void>) => {
			const control = this.rows.add(new Button(parent, {
				...defaultButtonStyles, ...options, onClick: () => {
					control.busy = true;
					void run().catch(error => this.notifications.error(error)).finally(() => { if (!control.isDisposed) control.busy = false; });
				}
			}));
			control.element.dataset.workflowControl = key;
			return control;
		};
		const header = h(document, 'div', { className: 'ash-workflow-heading' }, h(document, 'h2', {}, name));
		const edit = localize('workflow.edit', 'Edit goal');
		button(header, 'goal', { label: edit, title: edit, icon: Lxicon.edit, iconOnly: true }, () => this.actions.editGoal(record));
		this.body.append(header);
		if (goal && goal !== name) this.body.append(h(document, 'p', {}, goal));
		const projectLabel = names.join(' · ') || localize('workflow.addProjects', 'Link projects');
		button(this.body, 'projects', { label: projectLabel, title: localize('workflow.manage', 'Manage linked projects'), icon: Lxicon.folder, size: 'small' }, () => this.actions.editProjects(record));
		const backend = this.catalog.tasks;
		const paused = !!record.definition.paused;
		if (canSchedule || backend?.step || paused) {
			const heading = h(document, 'div', { className: 'ash-workflow-heading' }, h(document, 'h3', {}, localize('workflow.schedules', 'Schedules')));
			const pause = paused ? localize('workflow.resumeDelivery', 'Resume dispatch') : localize('workflow.pause', 'Pause dispatch');
			button(heading, 'pause', { label: pause, title: pause, size: 'small', presentation: 'secondary' }, () => this.actions.pause(record));
			this.body.append(heading);
			for (const plan of plans) {
				const row = h(document, 'div', { className: 'ash-workflow-schedule' });
				button(row, 'plan' + plan.id, { label: plan.name, title: plan.name, size: 'small' }, async () => this.actions.openSchedule(plan.id));
				if (plan.detail) row.append(h(document, 'p', {}, plan.detail));
				this.body.append(row);
			}
			if (paused) this.body.append(h(document, 'p', {}, localize('workflow.skipping', 'Dispatch paused. Scheduled deliveries are skipped and follow-ups wait until dispatch resumes.')));
			else button(this.body, 'schedule', { label: localize('workflow.addSchedule', 'Add schedule'), icon: Lxicon.addLarge, size: 'small' }, () => this.actions.schedule(record));
		}
		if (backend) {
			button(this.body, 'dispatch', { enabled: !paused, label: localize('workflow.route', 'Dispatch task'), icon: Lxicon.addLarge, size: 'small', presentation: 'secondary' }, () => this.actions.dispatch(record));
			if (activity && (activity.pending.length || activity.proposals.length)) {
				const section = h(document, 'section', {}, h(document, 'h3', {}, localize('workflow.suggestions', 'Awaiting confirmation')));
				for (const item of [...activity.pending, ...activity.proposals]) {
					const row = h(document, 'div', { className: 'ash-workflow-proposal' });
					const title = 'route' in item ? dispatchRoutes[item.route].label : localize('workflow.unfinished', 'Dispatch incomplete');
					const controls = h(document, 'div', { className: 'ash-workflow-heading' });
					row.append(h(document, 'strong', {}, title), h(document, 'p', {}, item.objective), controls);
					button(controls, 'confirm' + item.commandId, { enabled: !paused, label: 'route' in item ? localize('workflow.reviewOne', 'Review') : localize('workflow.resume', 'Retry'), size: 'small' },
						() => 'route' in item ? this.actions.dispatch(record, item) : this.actions.confirm(item));
					if ('route' in item) button(controls, 'dismiss' + item.commandId, { label: localize('workflow.dismiss', 'Dismiss'), size: 'small', presentation: 'secondary' }, () => backend.dismiss(record.workflowId, item.commandId));
					section.append(row);
				}
				this.body.append(section);
			}
		}
		if (backend?.step && (tasks.length || activity?.steps?.length)) {
			const heading = h(document, 'div', { className: 'ash-workflow-heading' }, h(document, 'h3', {}, localize('workflow.followUps', 'Follow-ups')));
			this.body.append(heading);
			button(heading, 'addStep', {
				label: localize('workflow.addStep', 'Add follow-up'), icon: Lxicon.addLarge, size: 'small', presentation: 'secondary',
				enabled: !paused && tasks.some(canAccept),
			}, () => this.actions.addStep(record, tasks));
			for (const [index, step] of steps.entries()) {
				const targets = [step.rule.source, ...step.rule.additionalSources ?? []];
				const sources = targets.map(target => tasks.find(task => sameTarget(task.target, target)));
				const names = sources.map(source => source?.title || localize('workflow.missing', 'Task unavailable'));
				const name = names.join(' · ');
				const row = h(document, 'section', { className: 'ash-workflow-step' });
				row.tabIndex = -1;
				row.dataset.workflowStep = step.stepId;
				const controls = h(document, 'div', { className: 'ash-workflow-heading' });
				row.append(h(document, 'strong', {}, step.rule.objective));
				if (sources.length > 1) {
					row.append(h(document, 'p', {}, localize('workflow.resultsReady', 'Results ready ({0}/{1})', step.sourceTurns?.filter(Boolean).length ?? 0, sources.length)));
					for (const [i, target] of targets.entries()) {
						const ready = step.sourceTurns?.[i];
						const status = !ready ? (target.type === 'issue' ? localize('workflow.waitIssue', 'Awaiting acceptance in Symphony') : localize('workflow.waitResult', 'Waiting for a result'))
							: target.type === 'issue' || step.evidence?.version === step.resultVersion ? localize('workflow.accepted', 'Accepted') : localize('workflow.acceptRequired', 'Result ready for acceptance');
						const ci = step.rule.ciSources?.some(t => sameTarget(t, target));
						const repair = step.rule.repair && sameTarget(step.rule.repair.source, target);
						const label = [names[i], status, repair && localize('workflow.repairTask', 'Repair owner'), ci && 'GitHub CI'].filter(Boolean).join(' · ');
						button(row, 'source' + step.stepId + ':' + i, { label, title: label, size: 'small', enabled: !!sources[i] && !sources[i]?.unavailable }, () => this.actions.openTask(target));
					}
				} else row.append(h(document, 'p', {}, localize('workflow.after', 'After acceptance of {0}', name)));
				row.append(h(document, 'p', {}, routes[index]));
				for (const line of verificationLines(step)) row.append(h(document, 'p', {}, line));
				const proof = step.evidence;
				if (!step.rule.reportFile && !step.rule.reportCheck && !step.rule.actions && proof && proof.p95Ms !== null && proof.report) row.append(h(document, 'p', {}, localize('workflow.observed', 'Measured p95 {0} ms · {1}', proof.p95Ms, proof.report)));
				row.append(h(document, 'span', {}, stepStatus(step)), controls);
				const action = stepActionLabel(step);
				if (action) button(controls, 'step' + step.stepId, { label: action, size: 'small', enabled: !paused, presentation: 'secondary' }, () => this.actions.decide(record, step, name));
				const url = workflowPrUrl(step);
				if (url) button(controls, 'pr' + step.stepId, { label: localize('workflow.openPr', 'Open PR'), title: url, size: 'small' }, async () => {
					await this.opener.open(url, { openExternal: true, allowCommands: false, allowContributedOpeners: false });
				});
				const recheck = step.status === 'checking' || step.status === 'retesting' || (step.status === 'needsIntervention' &&
					['attemptsExhausted', 'evidenceTimeout', 'mergeBlocked', 'reviewRequired', 'reviewTimeout', 'reviewUnconfirmed', 'integrationRequired', 'prBlocked'].includes(step.intervention ?? ''));
				if (recheck) button(controls, 'check' + step.stepId, {
					label: localize('workflow.recheck', 'Check again'), size: 'small', enabled: !paused,
				}, async () => backend.step?.({ workflowId: record.workflowId, stepId: step.stepId, expectedRevision: step.revision, action: { type: 'check' } }));
				const template = recheck && step.verification?.report !== 'passed' ? reportTemplate(step) : undefined;
				if (template) button(controls, 'copy' + step.stepId, {
					label: localize('workflow.copyTemplate', 'Copy report template'), size: 'small',
				}, () => this.clipboard.writeText(template));
				if (sources.length === 1 && sources[0] && !sources[0].unavailable) button(controls, 'source' + step.stepId, { label: localize('workflow.openSource', 'Open source'), size: 'small' }, () => this.actions.openTask(step.rule.source));
				if (step.target) button(controls, 'target' + step.stepId, { label: localize('workflow.source', 'Open task'), size: 'small' }, () => this.actions.openTask(step.target!));
				else if (step.status !== 'dispatching' && step.status !== 'merging') {
					const cancel = localize('workflow.cancelStep', 'Cancel follow-up');
					button(controls, 'cancel' + step.stepId, { label: cancel, title: cancel, icon: Lxicon.closeLarge, iconOnly: true, size: 'small' }, () => this.actions.decide(record, step, name, true));
				}
				this.body.append(row);
			}
		}
		const toolbar = h(document, 'div', { className: 'ash-workflow-heading' }, h(document, 'h3', {}, localize('workflow.taskCount', 'Tasks ({0})', tasks.length)));
		button(toolbar, 'link', { label: localize('workflow.link', 'Link tasks'), icon: Lxicon.link, size: 'small', presentation: 'secondary' }, () => this.actions.link(record));
		this.body.append(toolbar);
		if (!tasks.length) this.body.append(h(document, 'p', {}, localize('workflow.empty', 'Link a chat, Code session or Symphony issue to follow its progress here.')));
		for (const [group, label] of Object.entries(taskGroups)) {
			const items = tasks.filter(task => task.group === group);
			if (!items.length) continue;
			const section = h(document, 'section', {}, h(document, 'h3', {}, label));
			this.body.append(section);
			for (const { title, target, detail, unavailable } of items) {
				const key = JSON.stringify(target);
				const row = h(document, 'div', { className: 'ash-workflow-task' });
				const text = h(document, 'div');
				row.append(text);
				const open = button(text, key, { label: title, title, enabled: !unavailable, ariaLabel: [title, detail].join(', ') }, () => this.actions.openTask(target));
				open.element.classList.add('ash-workflow-open');
				text.append(h(document, 'p', {}, detail));
				if (backend && !paused && target.type === 'session' && !unavailable) {
					const follow = localize('workflow.follow', 'Continue {0}', title);
					button(row, 'append' + key, { label: follow, title: follow, icon: Lxicon.addLarge, iconOnly: true }, () => this.actions.dispatch(record, undefined, target));
				}
				const remove = localize('workflow.unlink', 'Unlink {0}', title);
				button(row, 'unlink' + key, { label: remove, title: remove, icon: Lxicon.closeLarge, iconOnly: true, size: 'small' }, () => this.actions.unlink(record, target));
				section.append(row);
			}
		}
		if (focused) ([...this.body.querySelectorAll<HTMLElement>('[data-workflow-control]')].find(item => item.dataset.workflowControl === focused) ?? this.body.querySelector<HTMLElement>('[data-workflow-control="link"]'))?.focus();
	}

	focusStep(stepId: string): void {
		const row = [...this.body.querySelectorAll<HTMLElement>('[data-workflow-step]')].find(item => item.dataset.workflowStep === stepId);
		if (!row) return this.focus();
		row.scrollIntoView({ block: 'nearest' });
		(row.querySelector<HTMLElement>('.ash-workflow-heading [data-workflow-control]:not(:disabled):not([aria-disabled="true"])') ?? row).focus();
	}

	override focus(): void { this.body.querySelector<HTMLElement>('[data-workflow-control="link"]')?.focus(); }
}
