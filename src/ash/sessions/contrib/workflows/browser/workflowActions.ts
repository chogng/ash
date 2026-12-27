import { workflowIssueOptions } from './workflowSchedule.js';
import { IAutomationDialogService } from '../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { SCHEDULED_CUSTOM_VIEW_ID } from '../../../../workbench/contrib/sessions/browser/automationsConstants.js';
import { scheduledTaskState } from '../../sessions/browser/views/scheduledTask.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';
import { IProjectService, projectFolders } from '../../../../platform/projects/common/projectService.js';
import { IQuickInputService, type IQuickPickItem, type IQuickPickSeparator } from '../../../../platform/quickinput/common/quickInput.js';
import type { WorkflowDestination, WorkflowDispatch, WorkflowProposal, WorkflowRecord, WorkflowRoute, WorkflowTarget, WorkflowStep, WorkflowStepRule, WorkflowStepAction } from '../../../../platform/workflows/common/workflowService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISession } from '../../../../workbench/services/sessions/common/session.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { ISymphonyService } from '../../symphony/browser/symphonyService.js';
import { IWorkflowCatalog } from './workflowCatalog.js';
import { publicationPolicy, stepActionLabel, stepPolicy, stepRoute, validReportPath, verificationLines } from './workflowSteps.js';
import { canAccept, sessionCandidate, type WorkflowTask } from './workflowTasks.js';

async function pick<T extends IQuickPickItem>(input: IQuickInputService, title: string, items: readonly (T | IQuickPickSeparator)[], selected?: readonly T[],
	search?: (value: string, signal: AbortSignal) => Promise<readonly T[]>): Promise<readonly T[] | undefined> {
	using lifetime = new DisposableStore();
	const picker = lifetime.add(input.createQuickPick<T>());
	picker.title = picker.ariaLabel = title;
	picker.canSelectMany = selected !== undefined;
	picker.items = items;
	if (selected) picker.selectedItems = selected;
	if (search) {
		const pending = lifetime.add(new MutableDisposable());
		const schedule = lifetime.add(new RunOnceScheduler(() => {
			const request = new AbortController();
			pending.value = toDisposable(() => request.abort());
			void search(picker.value, request.signal).then(hits => {
				if (request.signal.aborted) return;
				const picked = picker.selectedItems;
				const known = new Set([...items, ...picked].map(item => 'id' in item ? item.id : undefined));
				picker.items = [...hits.filter(hit => !known.has(hit.id)), ...picked.filter(item => !items.includes(item)), ...items];
				picker.selectedItems = picked;
				picker.busy = false;
			}, () => {
				if (request.signal.aborted) return;
				picker.busy = false;
				picker.description = localize('workflow.searchError', 'Could not search older sessions.');
			});
		}, 150));
		lifetime.add(picker.onDidChangeValue(value => {
			schedule.cancel();
			pending.clear();
			picker.description = undefined;
			picker.busy = !!value.trim();
			if (picker.busy) schedule.schedule();
		}));
	}
	return await new Promise(resolve => {
		lifetime.add(picker.onDidAccept(() => {
			const choice = picker.canSelectMany || picker.selectedItems.length ? picker.selectedItems : picker.activeItems;
			if (!picker.canSelectMany && !choice.length) return;
			resolve([...choice]);
			picker.hide();
		}));
		lifetime.add(picker.onDidHide(() => resolve(undefined)));
		picker.show();
	});
}

export const dispatchRoutes: Record<WorkflowRoute, IQuickPickItem> = {
	session: { label: localize('workflow.single', 'New session'), description: localize('workflow.singleHint', 'Independent work with its own history') },
	append: { label: localize('workflow.append', 'Continue a task'), description: localize('workflow.appendHint', 'Send to a linked session, queue if busy') },
	team: { label: localize('workflow.team', 'Team task'), description: localize('workflow.teamHint', 'Several roles need to coordinate') },
	issue: { label: localize('workflow.issue', 'Local Symphony issue'), description: localize('workflow.issueHint', 'Track a plan, review or retry on the board') },
};

export class WorkflowActions {
	constructor(
		@IWorkflowCatalog private readonly catalog: IWorkflowCatalog,
		@IAutomationDialogService private readonly schedules: IAutomationDialogService,
		@ICustomViewService private readonly views: ICustomViewService,
		@IDialogService private readonly dialogs: IDialogService,
		@ITeamsManagementService private readonly teams: ITeamsManagementService,
		@IQuickInputService private readonly input: IQuickInputService,
		@IProjectService private readonly projects: IProjectService,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionsService private readonly view: ISessionsService,
		@ISymphonyService private readonly symphony: ISymphonyService,
		@ICommandService private readonly commands: ICommandService,
	) { }

	async choose(projectId?: string): Promise<void> {
		const records = await this.catalog.refresh();
		const items = records.map(record => ({ label: record.definition.name, description: record.definition.goal, record }));
		const linked = items.filter(item => !projectId || item.record.definition.projectIds.includes(projectId));
		const choices: (IQuickPickItem & { record?: WorkflowRecord; })[] = [
			{ label: localize('workflow.create', 'New workflow…') }, ...linked,
		];
		if (projectId) {
			for (const item of items) {
				if (!linked.includes(item)) choices.push({ ...item, description: localize('workflow.attachProject', 'Link this project and open') });
			}
		}
		const choice = (await pick(this.input, localize('workflow.choose', 'Workflows'), choices))?.[0];
		if (!choice) return;
		let record = choice.record;
		if (!record) return this.create(projectId);
		if (projectId && !record.definition.projectIds.includes(projectId)) {
			record = await this.catalog.write({ ...record.definition, projectIds: [...record.definition.projectIds, projectId] }, record);
		}
		await this.openSession(record.sessionId, record.threadId);
	}

	async create(projectId?: string): Promise<void> {
		await this.createAndOpen(projectId);
	}

	private async createAndOpen(projectId?: string): Promise<WorkflowRecord | undefined> {
		const goal = (await this.input.input({
			title: localize('workflow.new', 'New workflow'),
			placeHolder: localize('workflow.prompt', 'What should this workflow achieve?'),
			validateInput: async value => value.trim() ? undefined : localize('workflow.required', 'Enter a goal.'),
		}))?.trim();
		if (!goal) return;
		const name = (await this.input.input({ title: localize('workflow.name', 'Workflow name'), value: Array.from(goal).slice(0, 50).join('') }))?.trim();
		if (!name) return;
		const projectIds = await this.chooseProjects(projectId ? [projectId] : []);
		if (!projectIds) return;
		const main = await this.catalog.write({ name, goal, projectIds, targets: [] });
		await this.openSession(main.sessionId, main.threadId);
		return main;
	}

	async editGoal(record: WorkflowRecord): Promise<void> {
		const goal = (await this.input.input({ title: localize('workflow.goal', 'Workflow goal'), value: record.definition.goal }))?.trim();
		if (goal && goal !== record.definition.goal) await this.catalog.write({ ...record.definition, goal }, record);
	}

	async editProjects(record: WorkflowRecord): Promise<void> {
		const projectIds = await this.chooseProjects(record.definition.projectIds);
		if (projectIds) await this.catalog.write({ ...record.definition, projectIds }, record);
	}

	private async chooseProjects(current: readonly string[]): Promise<string[] | undefined> {
		const items = (await this.projects.list()).filter(project => !project.archived).map(project => ({ id: project.id, label: project.name }));
		for (const id of current) {
			if (!items.some(item => item.id === id)) items.push({ id, label: localize('workflow.missingProject', 'Unavailable project ({0})', id) });
		}
		if (!items.length) return [];
		const selected = await pick(this.input, localize('workflow.projects', 'Linked projects (optional)'), items, items.filter(item => current.includes(item.id)));
		return selected?.map(item => item.id);
	}

	async link(record: WorkflowRecord): Promise<void> {
		await Promise.all([
			this.symphony.available && this.symphony.refresh(),
			!this.sessions.primaryCatalogReady && this.sessions.refresh(),
		]);
		const { conversations, projects } = this.symphony.state.get();
		const { targets } = record.definition;
		type Candidate = IQuickPickItem & { target: WorkflowTarget; };
		const candidates = (sessions: readonly ISession[]): Candidate[] => sessions.flatMap((session): Candidate[] => {
			if (!sessionCandidate(session, this.catalog.records.get(), conversations) || targets.some(item => item.type === 'session' && item.sessionId === session.sessionId)) return [];
			const chat = session.mainChat.get();
			if (!chat || chat.isArchived.get()) return [];
			return [{
				id: session.sessionId, label: session.title.get(), description: session.memoryNamespace === 'chat' ? 'Chat' : 'Code',
				target: { type: 'session', sessionId: session.sessionId, threadId: chat.threadId },
			}];
		});
		const items: (Candidate | IQuickPickSeparator)[] = candidates(this.sessions.getSessions());
		const issues: Candidate[] = [];
		for (const issue of conversations) {
			const project = projects.find(item => item.projectRecord.id === issue.projectId);
			if (!project || !issue.projectId || targets.some(item => item.type === 'issue' && item.jobId === issue.id)) continue;
			issues.push({ label: issue.title, description: [issue.identifier, project.projectRecord.name].join(' · '), target: { type: 'issue', projectId: issue.projectId, jobId: issue.id } });
		}
		if (issues.length) items.push({ type: 'separator', label: localize('workflow.issues', 'Symphony issues') }, ...issues);
		const search = this.sessions.searchSessions && this.sessions.hasMoreSessions?.(false)
			? async (value: string, signal: AbortSignal) => candidates(await this.sessions.searchSessions!(value, signal)) : undefined;
		if (!items.length && !search) throw new Error(localize('workflow.noCandidates', 'No other sessions or issues are available to link.'));
		const chosen = await pick<Candidate>(this.input, localize('workflow.linkPicker', 'Link existing sessions and issues'), items, [], search);
		if (chosen?.length) await this.catalog.write({ ...record.definition, targets: [...targets, ...chosen.map(item => item.target)] }, record);
	}

	async dispatch(record: WorkflowRecord, proposal?: WorkflowProposal, append?: Extract<WorkflowTarget, { type: 'session'; }>): Promise<void> {
		const tasks = this.catalog.tasks;
		if (!tasks) return;
		const suggested = proposal?.route;
		const sessions = record.definition.targets.flatMap(target => target.type === 'session' ? [target] : []);
		const choices = (Object.keys(dispatchRoutes) as WorkflowRoute[]).filter(route =>
			route === 'append' ? sessions.length > 0 : route !== 'issue' || this.symphony.available)
			.sort((a, b) => Number(b === suggested) - Number(a === suggested))
			.map(route => ({ ...dispatchRoutes[route], route }));
		const route = append ? 'append' : (await pick(this.input, localize('workflow.route', 'Dispatch task'), choices))?.[0]?.route;
		if (!route) return;
		const objective = (await this.input.input({
			title: dispatchRoutes[route].label, value: proposal?.objective,
			placeHolder: localize('workflow.objective', 'Describe the deliverable and how to verify it'),
			validateInput: async value => value.trim() && new TextEncoder().encode(value).length <= 4000 ? undefined : localize('workflow.objectiveRequired', 'Enter a task of up to 4,000 bytes.'),
		}))?.trim();
		if (!objective) return;
		const choice = await this.destination(record, route, append);
		if (!choice) return;
		const { destination, summary } = choice;
		const request = { workflowId: record.workflowId, commandId: proposal?.commandId ?? generateUuid(), expectedRevision: record.revision, objective, destination };
		await this.confirm(request, summary.filter(Boolean).join(' · '));
	}

	private async p95(limit: boolean): Promise<number | undefined> {
		const title = limit ? localize('workflow.limitInput', 'Maximum p95 in milliseconds') : localize('workflow.valueInput', 'Measured p95 in milliseconds');
		const value = await this.input.input({
			title, placeHolder: title,
			validateInput: async text => /^\d+$/.test(text.trim()) && Number(text) >= (limit ? 1 : 0) && Number(text) <= 4294967295 ?
				undefined : localize('workflow.invalidMs', 'Enter a whole number of milliseconds.'),
		});
		return value?.trim() ? Number(value) : undefined;
	}

	async addStep(record: WorkflowRecord, tasks: readonly WorkflowTask[]): Promise<void> {
		const enhanced = this.catalog.tasks?.supportsVerification;
		const canRepair = this.catalog.tasks?.supportsRepair;
		const available = tasks.filter(canAccept).map(task => ({ label: task.title, description: task.detail, task }));
		const multiple = { label: localize('workflow.combine', 'Combine results…'), description: localize('workflow.requireAll', 'Require all selected tasks'), task: undefined };
		const picked = (await pick<typeof available[number] | typeof multiple>(this.input, localize('workflow.chooseSource', 'Which result must be accepted first?'),
			enhanced && available.length > 1 ? [multiple, ...available] : available))?.[0];
		if (!picked) return;
		const sources = picked.task ? [picked] : await pick(this.input, localize('workflow.chooseAll', 'Select up to 16 upstream tasks'), available, []);
		if (!sources?.length) return;
		if (sources.length > 16) throw new Error(localize('workflow.sourceLimit', 'Select up to 16 tasks.'));
		const gate = (await pick(this.input, localize('workflow.requirements', 'Acceptance requirements'), [
			{ label: localize('workflow.onlyAccept', 'Accepted result'), metric: false, ci: false, file: false },
			{ label: localize('workflow.withRetest', 'Accepted result and p95 retest'), metric: true, ci: false, file: false },
			...(this.catalog.tasks?.supportsActions && this.catalog.tasks.supportsPrGate ? [
				{ label: localize('workflow.withAsh', 'Ash CI, workflow/list retest and PR review'), metric: true, ci: true, file: false, actions: true, ash: true },
				{ label: localize('workflow.withPrGate', 'Custom Actions retest and PR review'), metric: true, ci: true, file: false, actions: true, prGate: true },
			] : []),
			...(this.catalog.tasks?.supportsActions ? [{ label: localize('workflow.withActions', 'Acceptance, GitHub CI and an Actions artifact'), metric: true, ci: true, file: false, actions: true }] : []),
			...(canRepair ? [{ label: localize('workflow.withCheck', 'Acceptance, GitHub CI and a retest check'), metric: true, ci: true, file: false, check: true }] : []),
			...(enhanced ? [
				{ label: localize('workflow.withCi', 'Acceptance and GitHub CI'), metric: false, ci: true, file: false },
				{ label: localize('workflow.withFile', 'Acceptance and JSON retest'), metric: true, ci: false, file: true },
				{ label: localize('workflow.withBoth', 'Acceptance, GitHub CI and JSON retest'), metric: true, ci: true, file: true },
			] : []),
		]))?.[0];
		if (!gate) return;
		const remote = 'check' in gate;
		const usesActions = 'actions' in gate;
		const ci = (remote || usesActions) && sources.length > 1 ? await pick(this.input, localize('workflow.checkOwner', 'Which task owns the pull request and retest?'), sources) : gate.ci && sources.length > 1 ? await pick(this.input, localize('workflow.requireCi', 'Select tasks that each have one open pull request'), sources, sources) : gate.ci ? sources : [];
		if (!ci || (gate.ci && !ci.length)) return;
		const maxP95Ms = gate.metric ? await this.p95(true) : null;
		if (maxP95Ms === undefined) return;
		let actions: WorkflowStepRule['actions'];
		if ('ash' in gate) {
			actions = { workflow: 'blocking-ci.yml', artifact: 'ash-workflow-retest', prGate: true, push: false, merge: 'never' };
		} else if (usesActions) {
			const workflow = (await this.input.input({
				title: localize('workflow.runFile', 'GitHub Actions workflow triggered by a push or PR update'),
				placeHolder: 'retest.yml',
				validateInput: async value => /^[a-zA-Z0-9_.-]+\.ya?ml$/.test(value.trim()) && value.trim().length <= 128 ? undefined : localize('workflow.workflowRequired', 'Enter a workflow filename such as retest.yml.'),
			}))?.trim();
			if (!workflow) return;
			const artifact = (await this.input.input({
				title: localize('workflow.artifactName', 'Exact name of the artifact containing retest.json'),
				placeHolder: 'ash-retest',
				validateInput: async value => value.trim() && new TextEncoder().encode(value.trim()).length <= 128 && !Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ? undefined : localize('workflow.artifactRequired', 'Enter an artifact name up to 128 bytes.'),
			}))?.trim();
			if (!artifact) return;
			actions = { workflow, artifact, ...('prGate' in gate ? { prGate: true } : {}), push: false, merge: 'never' };
		}
		let reportCheck: WorkflowStepRule['reportCheck'];
		if (remote) {
			const name = (await this.input.input({
				title: localize('workflow.checkName', 'Retest check on the pull request head'),
				placeHolder: localize('workflow.checkExample', 'Exact check name'),
				validateInput: async value => value.trim() && new TextEncoder().encode(value).length <= 128 ? undefined : localize('workflow.checkRequired', 'Enter a check name up to 128 bytes.'),
			}))?.trim();
			if (!name) return;
			const appSlug = (await this.input.input({
				title: localize('workflow.checkApp', 'Trusted GitHub App that publishes the JSON summary'),
				placeHolder: localize('workflow.checkAppSlug', 'GitHub App slug'),
				validateInput: async value => /^[a-z0-9-]{1,100}$/.test(value) ? undefined : localize('workflow.slugRequired', 'Use lowercase letters, digits and hyphens.'),
			}))?.trim();
			if (!appSlug) return;
			reportCheck = { name, appSlug };
		}
		let reportFile: WorkflowStepRule['reportFile'];
		if (gate.file) {
			const folders = (await this.projects.list()).flatMap(project => !project.archived && record.definition.projectIds.includes(project.id)
				? projectFolders(project).filter(folder => folder.scheme === 'file').map(folder => ({ label: project.name, description: folder.fsPath, projectId: project.id })) : []);
			if (!folders.length) throw new Error(localize('workflow.needFolder', 'Link a project with a local source folder first.'));
			const selected = (await pick(this.input, localize('workflow.reportFolder', 'Folder containing the retest report'), folders))?.[0];
			if (!selected) return;
			const path = (await this.input.input({
				title: localize('workflow.reportFile', 'Retest report file'), placeHolder: localize('workflow.relativeJson', 'Relative path to a JSON file'),
				validateInput: async value => validReportPath(value.trim()) ? undefined : localize('workflow.badPath', 'Enter a relative JSON path such as reports/startup.json.'),
			}))?.trim();
			if (!path) return;
			reportFile = { projectId: selected.projectId, root: selected.description, path };
		}
		const sourceNames = sources.map(item => item.label).join(' · ');
		const route = (await pick(this.input, localize('workflow.followUpOwner', 'Who handles the next task?'), [
			{ ...dispatchRoutes.team, route: 'team' as const },
			...(this.symphony.available ? [{ ...dispatchRoutes.issue, route: 'issue' as const }] : []),
		]))?.[0];
		if (!route) return;
		const objective = (await this.input.input({
			title: route.label, placeHolder: localize('workflow.objective', 'Describe the deliverable and how to verify it'),
			validateInput: async value => value.trim() && new TextEncoder().encode(value).length <= 4000 ? undefined : localize('workflow.objectiveRequired', 'Enter a task of up to 4,000 bytes.'),
		}))?.trim();
		if (!objective) return;
		const choice = await this.destination(record, route.route);
		if (!choice) return;
		const policies = [
			{ label: stepPolicy(false), description: localize('workflow.askHint', 'Wake the main conversation for a decision'), automatic: false },
			{ label: stepPolicy(true), description: localize('workflow.autoHint', 'Send this task once without another approval'), automatic: true },
		];
		const repairOption = { label: localize('workflow.withRepair', 'Repair and retest…'), description: localize('workflow.repairHint', 'Send failed checks back to one upstream task'), automatic: undefined };
		const after = localize('workflow.whenAccepted', 'After acceptance');
		const offerRepair = canRepair && (gate.file || gate.ci) && ci.length <= 1;
		const title = offerRepair ? localize('workflow.repairOrDispatch', 'Repair on failure or dispatch after acceptance') : after;
		let policy = (await pick<typeof policies[number] | typeof repairOption>(this.input, title,
			offerRepair ? [...policies, repairOption] : policies))?.[0];
		if (!policy) return;
		let repair: WorkflowStepRule['repair'];
		let repairLabel: string | undefined;
		if (policy.automatic === undefined) {
			const owner = ci[0] ?? (sources.length === 1 ? sources[0] : (await pick(this.input, localize('workflow.repairOwner', 'Which upstream task should fix the result?'), sources))?.[0]);
			if (!owner) return;
			const budget = (await pick(this.input, localize('workflow.repairLimit', 'Maximum automatic repairs for {0}', owner.label),
				[1, 2, 3].map(count => ({ label: count === 1 ? localize('workflow.oneRepair', '1 repair') : localize('workflow.moreRepairs', '{0} repairs', count), count }))))?.[0];
			if (!budget) return;
			repair = { source: owner.task.target, maxAttempts: budget.count };
			repairLabel = localize('workflow.repairConsent', 'On failure, reopen {0} for repair and retest. Repair limit is {1}. The main conversation will ask for help if verification stalls or the limit is reached.', owner.label, budget.count);
			policy = (await pick(this.input, after, policies))?.[0];
			if (!policy) return;
		}
		if (actions) {
			if (repair) {
				const push = (await pick(this.input, localize('workflow.afterFix', 'After a local repair'), [
					{ label: localize('workflow.manualPush', 'Wait for a manual push'), push: false },
					{ label: localize('workflow.autoPush', 'Push one repair commit to the PR branch'), push: true },
				]))?.[0];
				if (!push) return;
				actions.push = push.push;
				if (actions.prGate && this.catalog.tasks?.supportsReviewRequests) {
					const review = (await pick(this.input, localize('workflow.afterGreen', 'After the repaired commit passes CI and retesting'), [
						{ label: localize('workflow.manualReview', 'Request re-review manually'), notify: false },
						{ label: localize('workflow.autoReview', 'Ask the original reviewers to review again'), notify: true },
					]))?.[0];
					if (!review) return;
					actions.requestReview = review.notify;
				}
			}
			const merge = (await pick(this.input, localize('workflow.mergePolicy', 'Pull request before dispatch'), [
				{ label: localize('workflow.noMerge', 'Leave the pull request open'), merge: 'never' as const },
				{ label: localize('workflow.askMerge', 'Confirm squash merge in the main conversation'), merge: 'confirm' as const },
				{ label: localize('workflow.autoMerge', 'Squash merge automatically with approval on this commit'), merge: 'automatic' as const },
			]))?.[0];
			if (!merge) return;
			actions.merge = merge.merge;
		}
		const rule: WorkflowStepRule = {
			source: sources[0].task.target, additionalSources: sources.length > 1 ? sources.slice(1).map(item => item.task.target) : undefined,
			ciSources: ci.length ? ci.map(item => item.task.target) : undefined, reportFile, reportCheck, repair, actions,
			destination: choice.destination, objective, maxP95Ms, automatic: policy.automatic,
		};
		const explanation = policy.automatic ? localize('workflow.autoConsent', 'An eligible result can start this task immediately, even when the window is closed.') :
			localize('workflow.askConsent', 'The main conversation will ask for confirmation before this task starts.');
		const { confirmed } = await this.dialogs.confirm({
			message: localize('workflow.after', 'After acceptance of {0}', sourceNames),
			detail: [objective, choice.summary.filter(Boolean).join(' · '), stepRoute(rule, this.teams.teams.get()),
				ci.length && ['GitHub CI', ...ci.map(item => item.label)].join(' · '),
				reportCheck && localize('workflow.checkConsent', 'Use the JSON summary from {0} published by {1} on this commit.', reportCheck.name, reportCheck.appSlug),
				actions && [actions.workflow, actions.artifact, 'retest.json'].join(' · '),
				'ash' in gate && localize('workflow.ashSamples', 'Requires 20 workflow/list measurements from the macOS Electron job on the current PR merge commit.'),
				actions?.prGate && repair && localize('workflow.returnPr', 'Change requests on this commit, conflicts and base updates use the same repair limit. Every fix requires fresh acceptance.'),
				actions && localize('workflow.trustActions', 'Use a trusted workflow. A passing report on the PR commit can satisfy this requirement. Review the PR and branches separately before enabling writes.'),
				actions?.requestReview && localize('workflow.reviewConsent', 'GitHub may notify up to 10 people who requested changes on the failed commit. Each repair needs their approval on the new commit.'),
				actions && publicationPolicy(actions),
				repairLabel,
				reportFile && [reportFile.root, reportFile.path].join(' · '),
				reportFile && localize('workflow.trustReport', 'Only use a trusted report. A matching file can satisfy the retest requirement.'),
				explanation].filter(Boolean).join('\n\n'),
			primaryButton: localize('workflow.addStep', 'Add follow-up'),
		});
		if (confirmed) await this.catalog.tasks?.step?.({ workflowId: record.workflowId, stepId: generateUuid(), expectedRevision: 0, action: { type: 'create', rule } });
	}

	async decide(record: WorkflowRecord, step: WorkflowStep, source: string, cancel = false): Promise<void> {
		const version = step.resultVersion;
		const primaryButton = cancel ? localize('workflow.cancelStep', 'Cancel follow-up') : stepActionLabel(step);
		if (!primaryButton) return;
		let action: WorkflowStepAction;
		let evidence = '';
		if (cancel) action = { type: 'cancel' };
		else if (!version) return;
		else if (step.status === 'authorizePublication' || step.status === 'confirmMerge') {
			const head = step.verification?.heads[0];
			if (!head || !step.actions?.writable || !step.rule.actions || !this.catalog.tasks?.supportsActions) return;
			action = { type: step.status, version, head };
			evidence = [head, step.actions.base + ' · ' + step.actions.baseSha,
				step.status === 'authorizePublication' && step.rule.actions.requestReview && localize('workflow.reviewConsent', 'GitHub may notify up to 10 people who requested changes on the failed commit. Each repair needs their approval on the new commit.'),
				step.status === 'authorizePublication' && step.rule.actions.prGate ? localize('workflow.baseConsent', 'Authorization covers this PR and forward updates of its base branch. When automatic push is enabled, a repair may merge that base into the PR branch. Rewritten history stops the workflow.') :
					step.status === 'authorizePublication' ? localize('workflow.writeConsent', 'This follow-up may run in the background on this PR and its repair commits. A change of account, branches or base commit stops it.') :
						localize('workflow.mergeConsent', 'Squash merge this exact commit after rechecking GitHub and the retest report. This updates the base branch.')].filter(Boolean).join('\n');
		}
		else if (step.status === 'confirm' || step.status === 'blocked') {
			action = { type: step.status === 'confirm' ? 'confirm' : 'retry', version };
		} else {
			let p95Ms: number | null = null;
			let report: string | null = null;
			if (step.rule.maxP95Ms !== null && !step.rule.reportFile && !step.rule.reportCheck && !step.rule.actions) {
				const measured = await this.p95(false);
				if (measured === undefined) return;
				const reference = (await this.input.input({
					title: localize('workflow.reference', 'Retest report'), placeHolder: localize('workflow.reportHint', 'Report link, path or run ID'),
					validateInput: async text => text.trim() && new TextEncoder().encode(text).length <= 1024 ? undefined : localize('workflow.invalidReference', 'Enter a reference of up to 1,024 bytes.'),
				}))?.trim();
				if (!reference) return;
				p95Ms = measured;
				report = reference;
				evidence = localize('workflow.observed', 'Measured p95 {0} ms · {1}', measured, reference);
				if (measured > step.rule.maxP95Ms) evidence += '\n' + localize('workflow.willWait', 'Dispatch will wait for a passing retest.');
			}
			action = { type: 'accept', version, p95Ms, report };
		}
		const dest = step.rule.destination;
		if (!step.rule.reportFile && !step.rule.reportCheck && !step.rule.actions && !evidence && step.evidence?.report && step.evidence.p95Ms !== null) {
			evidence = localize('workflow.observed', 'Measured p95 {0} ms · {1}', step.evidence.p95Ms, step.evidence.report);
		}
		const folder = dest.type === 'issue' ? dest.directory : dest.type === 'session' ? dest.root : undefined;
		const { confirmed } = await this.dialogs.confirm({
			message: localize('workflow.stepDecision', '{0} · {1}', primaryButton, source),
			detail: [step.rule.objective, stepRoute(step.rule, this.teams.teams.get()), folder, ...verificationLines(step), evidence].filter(Boolean).join('\n\n'),
			primaryButton,
		});
		if (confirmed) await this.catalog.tasks?.step?.({ workflowId: record.workflowId, stepId: step.stepId, expectedRevision: step.revision, action });
	}

	async pause(record: WorkflowRecord): Promise<void> {
		const paused = !record.definition.paused;
		if (paused && !(await this.dialogs.confirm({
			message: localize('workflow.pauseConfirm', 'Pause dispatch for {0}?', record.definition.name),
			detail: localize('workflow.pauseDetail', 'Scheduled deliveries will be skipped. Follow-ups will wait until dispatch resumes. Active tasks will continue and report their results.'),
			primaryButton: localize('workflow.pause', 'Pause dispatch'),
		})).confirmed) return;
		await this.catalog.write({ ...record.definition, paused }, record);
	}

	openSchedule(id: string): void {
		this.views.showCustomView(SCHEDULED_CUSTOM_VIEW_ID, { state: scheduledTaskState(id) });
	}

	async schedule(record?: WorkflowRecord): Promise<void> {
		if (!record) {
			const workflows = await this.catalog.refresh();
			const choices: (IQuickPickItem & { item?: WorkflowRecord; })[] = [
				{ label: localize('workflow.create', 'New workflow…') },
				...workflows.map(item => ({ label: item.definition.name, description: item.definition.goal, item })),
			];
			const selected = (await pick(this.input, localize('workflow.scheduleIn', 'Choose a workflow'), choices))?.[0];
			if (!selected) return;
			record = selected.item ?? await this.createAndOpen();
			if (!record) return;
		}
		const choices = [
			{ label: localize('workflow.wake', 'Wake main conversation'), description: localize('workflow.wakeHint', 'Ask for a summary or decision. Queue if busy.'), route: 'main' as const },
			{ ...dispatchRoutes.team, route: 'team' as const },
			...(this.symphony.available ? [{ ...dispatchRoutes.issue, route: 'issue' as const }] : []),
		];
		const selected = (await pick(this.input, localize('workflow.deliverTo', 'Scheduled delivery'), choices))?.[0];
		if (!selected) return;
		const choice = selected.route === 'main' ? { destination: null, summary: [selected.label] } : await this.destination(record, selected.route);
		if (!choice) return;
		await this.schedules.showAutomationDialog({
			workflowLabel: [record.definition.name, ...choice.summary].filter(Boolean).join(' · '),
			initialValues: {
				target: {
					providerId: LOCAL_AGENT_HOST_PROVIDER_ID, directory: '', session: {
						type: 'workflow', workflowId: record.workflowId, destination: choice.destination,
					}
				}
			},
		});
	}

	private async destination(record: WorkflowRecord, route: WorkflowRoute, append?: Extract<WorkflowTarget, { type: 'session'; }>) {
		let destination: WorkflowDestination;
		const summary: string[] = [dispatchRoutes[route].label];
		if (route === 'append') {
			const sessions = record.definition.targets.flatMap(target => target.type === 'session' ? [target] : []);
			await this.sessions.resolveSessions?.(sessions.map(task => task.sessionId));
			const available = sessions.flatMap(task => {
				const session = this.sessions.getSession(task.sessionId);
				if (!session || session.isArchived.get() || session.getChat(task.threadId)?.isArchived.get() !== false) return [];
				return [{ label: session.title.get(), description: task.threadId, task }];
			});
			const selected = append ? available.find(item => item.task === append)
				: (await pick(this.input, dispatchRoutes.append.label, available))?.[0];
			if (!selected) return;
			summary.push(selected.label, selected.task.threadId);
			destination = { type: 'append', sessionId: selected.task.sessionId, threadId: selected.task.threadId };
		} else if (route === 'issue') {
			await this.symphony.refresh();
			const state = this.symphony.state.get();
			const projects = state.projects.flatMap(({ projectRecord }) => record.definition.projectIds.includes(projectRecord.id)
				? projectRecord.sourceFolders.map(folder => ({ label: projectRecord.name, description: folder.fsPath, projectRecord })) : []);
			if (!projects.length) throw new Error(localize('workflow.needFolder', 'Link a project with a local source folder first.'));
			const selected = (await pick(this.input, localize('workflow.issueProject', 'Symphony project and folder'), projects))?.[0];
			if (!selected) return;
			const choice = (await pick(this.input, dispatchRoutes.issue.label, workflowIssueOptions))?.[0];
			if (!choice) return;
			const project = selected.projectRecord;
			const teamId = project.issueTeamId ?? project.defaultTeamId ?? state.issueSettings?.teamId;
			if (teamId) await this.teams.refresh();
			const team = teamId ? this.teams.teams.get().find(item => item.teamId === teamId)?.name ?? teamId : localize('workflow.solo', 'Single agent');
			summary.push(selected.label, selected.description, choice.label, team);
			destination = { type: 'issue', projectId: project.id, directory: selected.description, template: choice.template, mode: choice.mode };
		} else {
			const projects = (await this.projects.list()).filter(project => !project.archived && record.definition.projectIds.includes(project.id));
			const chat = localize('workflow.folderless', 'Chat without a folder');
			const locations = projects.flatMap(project => [
				...projectFolders(project).map(folder => ({ label: project.name, description: folder.fsPath, projectId: project.id, root: folder.fsPath as string | null })),
				{ label: project.name, description: chat, projectId: project.id, root: null },
			]);
			const anywhere = { label: chat, description: '', projectId: null, root: null };
			const location = projects.length ? (await pick(this.input, localize('workflow.location', 'Task project and folder'), [...locations, anywhere]))?.[0] : anywhere;
			if (!location) return;
			summary.push(location.label, location.description);
			let team = null;
			if (route === 'team') {
				await this.teams.refresh();
				const available = this.teams.teams.get().filter(item => item.status === 'active');
				if (!available.length) throw new Error(localize('workflow.needTeam', 'Create a team in Settings first.'));
				const selected = (await pick(this.input, dispatchRoutes.team.label, available.map(item => ({
					label: item.name, description: item.members.map(member => member.name).join(', '), team: item,
				}))))?.[0];
				if (!selected) return;
				summary.push(selected.label, selected.description);
				team = { teamId: selected.team.teamId, revision: selected.team.revision };
			}
			destination = { type: 'session', projectId: location.projectId, root: location.root, team };
		}
		return { destination, summary };
	}

	async confirm(request: WorkflowDispatch, description?: string): Promise<void> {
		const target = request.destination;
		const fallback = target.type === 'issue' ? [target.projectId, target.directory, target.mode] :
			target.type === 'append' ? [dispatchRoutes.append.label, target.threadId] :
				[target.team?.teamId ?? dispatchRoutes.session.label, target.projectId, target.root];
		const { confirmed } = await this.dialogs.confirm({
			message: description ?? fallback.filter(Boolean).join(' · '),
			detail: request.objective,
			primaryButton: localize('workflow.confirm', 'Dispatch'),
		});
		if (confirmed) await this.catalog.tasks?.dispatch(request);
	}

	async unlink(record: WorkflowRecord, target: WorkflowTarget): Promise<void> {
		await this.catalog.write({ ...record.definition, targets: record.definition.targets.filter(item => item !== target) }, record);
	}

	async openTask(target: WorkflowTarget): Promise<void> {
		if (target.type === 'issue') {
			await this.commands.executeCommand('sessions.open.symphonyIssue', target.projectId, target.jobId);
		} else {
			await this.openSession(target.sessionId, target.threadId);
		}
	}

	private async openSession(sessionId: string, threadId: string): Promise<void> {
		const session = await this.sessions.readCatalog(sessionId);
		if (!session?.memoryNamespace || session.backendSessionId !== undefined || session.isArchived.get() || session.getChat(threadId)?.isArchived.get() !== false) {
			throw new Error(localize('workflow.unavailable', 'This conversation is unavailable. It may have been archived or deleted.'));
		}
		if (session.memoryNamespace === 'code') {
			await this.view.openSession(sessionId, threadId, { reveal: 'code' });
			return;
		}
		await this.sessions.prepareThread(sessionId, threadId);
		this.view.selectChatThread(sessionId, threadId);
		await this.commands.executeCommand(SHOW_ASH_CHAT_COMMAND);
	}
}
