import { APP_SERVER_METHODS, type SymphonyConversation as ConversationDto, type SymphonyProjectChange, type SymphonyProjectDto, type SymphonySnapshot as SnapshotDto } from '../../../../../.build/protocol/typescript/index.js';
import type { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellationError, onUnexpectedError } from '../../../base/common/errors.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { localize } from '../../../nls.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { AppServerRemoteError } from '../../agentHost/common/appServerError.js';
import type { SymphonyIssueEditor, SymphonyIssueTarget, SymphonyIssueUpdate, SymphonyIssueSettingChange, SymphonyAutomation, SymphonyTaskTarget, ISymphonyBackend, ISymphonyProjectCatalog, SymphonyConversation, SymphonyControl, SymphonyDisplayOptions, SymphonyProjectDetails, SymphonyProjectRecord, SymphonySnapshot, SymphonySubmitMode, SymphonyPullTarget, SymphonyWorkflow } from '../common/symphonyService.js';

export class AppServerSymphonyService extends Disposable implements ISymphonyBackend {
	private readonly changed = this._register(new Emitter<void>());
	private readonly catalog: AppServerSymphonyProjects;
	public readonly onDidChange = this.changed.event;
	constructor(private readonly client: AppServerProtocolClient) {
		super();
		this.catalog = new AppServerSymphonyProjects(client);
		this._register(client.onStateChange(state => { if (state === 'ready') { this.changed.fire(); } }));
		this._register(client.onNotification(notification => { if (notification.method === 'symphony/changed') { this.changed.fire(); } }));
	}
	public get projects(): ISymphonyProjectCatalog | undefined {
		return this.client.capabilities?.contracts.symphonyProjects?.version === 9 ? this.catalog : undefined;
	}
	public async read(): Promise<SymphonySnapshot> { return snapshot(await this.client.request(APP_SERVER_METHODS['symphony/read'], {}).catch(explain)); }
	public async submit(target: SymphonyTaskTarget, title: string, prompt: string, mode?: SymphonySubmitMode, projectId?: string): Promise<SymphonyConversation> {
		return conversation(await this.client.request(APP_SERVER_METHODS['symphony/submit'], { ...target, title, prompt, projectId, commandId: target.commandId ?? generateUuid(), ...(mode === 'backlog' ? { mode } : {}) }).catch(error => explainSubmission(error, target.repository)));
	}
	public async readIssue(target: SymphonyIssueTarget, token: CancellationToken): Promise<SymphonyIssueEditor> {
		if (token.isCancellationRequested) throw new CancellationError();
		const operationId = generateUuid();
		const response = this.client.request(APP_SERVER_METHODS['symphony/issue/read'], { ...target, operationId });
		const listener = token.onCancellationRequested(() => {
			void this.client.request(APP_SERVER_METHODS['github/cancel'], { operationId }).catch(onUnexpectedError);
		});
		try {
			const editor = await response;
			if (token.isCancellationRequested) throw new CancellationError();
			return editor;
		} catch (error) { return explainIssue(error, false); }
		finally { listener.dispose(); }
	}
	public async updateIssue(target: SymphonyIssueTarget, expectedRevision: string, change: SymphonyIssueUpdate): Promise<void> {
		const { title, body, state, labels, assignees } = change;
		await this.client.request(APP_SERVER_METHODS['symphony/issue/update'], {
			...target, expectedRevision, operationId: generateUuid(), title, body, state,
			labels: labels?.slice(), assignees: assignees?.slice(),
		}).catch(error => explainIssue(error, true));
	}
	public async publish(projectId: string, id: string, repository: string): Promise<SymphonyConversation> {
		return conversation(await this.client.request(APP_SERVER_METHODS['symphony/publish'], { projectId, id, repository })
			.catch(error => explainSubmission(error, repository)));
	}
	public async control(id: string, control: SymphonyControl, planTurnId?: string): Promise<void> { await this.client.request(APP_SERVER_METHODS['symphony/control'], { id, control, planTurnId, commandId: generateUuid() }).catch(explain); }
	public async updateIssueSetting(change: SymphonyIssueSettingChange): Promise<void> {
		await this.client.request(APP_SERVER_METHODS['symphony/issueSettings/update'], {
			commandId: generateUuid(),
			change,
		}).catch(error => {
			if (error instanceof AppServerRemoteError && error.errorName === 'SymphonyInvalid') {
				throw new Error(localize('symphony.invalidSetting', 'Check the issue setting and try again.'));
			}
			return explain(error);
		});
	}
	public async enable(workflowId: string, enabled: boolean, settings: { projectId: string; automation?: SymphonyAutomation; }): Promise<void> {
		await this.client.request(APP_SERVER_METHODS['symphony/enable'], {
			workflowId, enabled, commandId: generateUuid(), projectId: settings.projectId,
			automation: settings.automation,
		}).catch(explain);
	}
	public async pull(target: SymphonyPullTarget, projectId?: string): Promise<void> {
		const params = 'workflowId' in target
			? { projectId, workflowId: target.workflowId, requiredLabels: target.requiredLabels?.slice() }
			: { projectId, repository: target.repository, directory: target.directory, requiredLabels: [...target.requiredLabels] };
		await this.client.request(APP_SERVER_METHODS['symphony/pull'], params).catch(explain);
	}
	public async messages(id: string) {
		const result = await this.client.request(APP_SERVER_METHODS['symphony/messages'], { id }).catch(explain);
		return { conversation: conversation(result.conversation), description: result.description ?? '', messages: result.messages };
	}
}

class AppServerSymphonyProjects implements ISymphonyProjectCatalog {
	constructor(private readonly client: AppServerProtocolClient) { }

	async list(): Promise<readonly SymphonyProjectRecord[]> {
		const { projects } = await this.client.request(APP_SERVER_METHODS['symphony/project/list'], { includeArchived: true }).catch(explainProject);
		return projects.map(projectFromDto);
	}
	async read(id: string): Promise<SymphonyProjectRecord> {
		return projectFromDto(await this.client.request(APP_SERVER_METHODS['symphony/project/read'], { projectId: id }).catch(explainProject));
	}
	async create(id: string, details: SymphonyProjectDetails): Promise<SymphonyProjectRecord> {
		const { project } = await this.client.request(APP_SERVER_METHODS['symphony/project/create'], {
			commandId: id, projectId: id, ...projectDetailsToDto(details),
		}).catch(explainProject);
		return projectFromDto(project);
	}
	edit(project: SymphonyProjectRecord, details: SymphonyProjectDetails): Promise<SymphonyProjectRecord> {
		return this.update(project, { type: 'edit', ...projectDetailsToDto(details) });
	}
	setDefaultDisplay(project: SymphonyProjectRecord, display: SymphonyDisplayOptions): Promise<SymphonyProjectRecord> {
		return this.update(project, { type: 'setDefaultDisplay', display: { ...display, properties: [...display.properties] } });
	}
	addSourceFolder(project: SymphonyProjectRecord, folder: URI): Promise<SymphonyProjectRecord> {
		return this.update(project, { type: 'addSourceFolder', folder: folder.toString() });
	}
	private async update(project: SymphonyProjectRecord, change: SymphonyProjectChange): Promise<SymphonyProjectRecord> {
		const result = await this.client.request(APP_SERVER_METHODS['symphony/project/update'], {
			commandId: generateUuid(), projectId: project.id, expectedRevision: project.revision, change,
		}).catch(explainProject);
		return projectFromDto(result.project);
	}
	async delete(project: SymphonyProjectRecord): Promise<void> {
		await this.client.request(APP_SERVER_METHODS['symphony/project/delete'], {
			commandId: generateUuid(), projectId: project.id, expectedRevision: project.revision,
		}).catch(explainProject);
	}
	archive(project: SymphonyProjectRecord): Promise<SymphonyProjectRecord> {
		return this.update(project, { type: 'archive' });
	}
	restore(project: SymphonyProjectRecord): Promise<SymphonyProjectRecord> {
		return this.update(project, { type: 'restore' });
	}
	async ensureDefaultTeam(projectId: string, coordinatorResponsibility: string): Promise<SymphonyProjectRecord> {
		const { project } = await this.client.request(APP_SERVER_METHODS['symphony/project/team/ensure'], { projectId, coordinatorResponsibility }).catch(explainProject);
		return projectFromDto(project);
	}
	async removeBot(projectId: string, memberId: string, expectedTeamRevision: number, coordinatorResponsibility: string): Promise<void> {
		await this.client.request(APP_SERVER_METHODS['symphony/project/bots/remove'], {
			commandId: generateUuid(), projectId, memberId, expectedTeamRevision, coordinatorResponsibility,
		}).catch(explainProject);
	}
}

function projectDetailsToDto({ name, description, repositoryUrls, sourceFolders, issueTeamId }: SymphonyProjectDetails) {
	return {
		name, description, issueTeamId, repositoryUrls: [...repositoryUrls],
		sourceFolders: sourceFolders.map(folder => folder.toString()),
	};
}

function projectFromDto(project: SymphonyProjectDto): SymphonyProjectRecord {
	return {
		id: project.projectId, issueTeamId: project.issueTeamId, name: project.name, revision: project.revision,
		description: project.description, repositoryUrls: project.repositoryUrls,
		createdAtMs: project.createdAtMs, updatedAtMs: project.updatedAtMs,
		defaultDisplay: project.defaultDisplay,
		sourceFolders: project.sourceFolders.map(folder => URI.parse(folder)), defaultTeamId: project.defaultTeamId ?? undefined, archived: project.archived,
	};
}

function explainProject(error: unknown): never {
	if (error instanceof AppServerRemoteError && error.errorName === 'SymphonyInvalid') {
		throw new Error(localize('symphony.projectInvalidDetails', 'Check the project name, repository URLs and working directories.'), { cause: error });
	}
	if (error instanceof AppServerRemoteError && (error.errorName === 'SymphonyConflict' || error.errorName === 'TeamRevisionConflict')) {
		throw new Error(localize('symphony.projectConflict', 'This Symphony project changed. Refresh and try again.'), { cause: error });
	}
	throw new Error(localize('symphony.projectRequestFailed', 'Could not access the Symphony project. Check the connection and try again.'), { cause: error });
}

function snapshot(value: SnapshotDto): SymphonySnapshot {
	const workflows: SymphonyWorkflow[] = [];
	for (const workflow of value.workflows) {
		const tracker = workflow.tracker;
		if (tracker !== 'local' && tracker !== 'github') continue;
		workflows.push({
			...workflow, tracker, autoDispatch: workflow.autoDispatch ?? false,
			pullRequested: workflow.pullRequested ?? false, pullError: issueError(workflow.pullError), error: issueError(workflow.error),
		});
	}
	const workflowIds = new Set(workflows.map(workflow => workflow.id));
	return {
		issueSettings: value.issueSettings, workflows,
		conversations: value.conversations.filter(item => workflowIds.has(item.workflowId)).map(conversation),
	};
}
function conversation(value: ConversationDto): SymphonyConversation {
	return {
		id: value.id, backlog: value.backlog, planFirst: value.planFirst, pendingPlanTurnId: value.pendingPlanTurnId, projectId: value.projectId, workflowId: value.workflowId, identifier: value.identifier, title: value.title, status: value.status,
		stage: value.stage ?? legacyStage(value.status), issueUrl: issueUrl(value.issueUrl), issueState: value.issueState ?? undefined,
		assignees: value.assignees, creator: value.creator, parentIssueId: value.parentIssueId, milestone: value.milestone,
		dueAtMs: value.dueAtMs, createdAtMs: value.createdAtMs, updatedAtMs: value.updatedAtMs,
		statusChangedAtMs: value.statusChangedAtMs, completedAtMs: value.completedAtMs,
		labels: value.labels ?? [], priority: value.priority ?? undefined, sessionId: value.sessionId ?? undefined, threadId: value.threadId ?? undefined,
		tokens: value.usage.inputTokens.reported + value.usage.outputTokens.reported, tokensComplete: value.usage.inputTokens.complete && value.usage.outputTokens.complete,
		durationMs: value.durationMs, error: issueError(value.error)
	};
}

function issueError(error: string | null | undefined): string | undefined {
	switch (error) {
		case 'symphony.pullAuthentication': return localize('symphony.pullAuthentication', 'Could not pull issues. Sign in to GitHub again.');
		case 'symphony.pullDenied': return localize('symphony.pullDenied', 'Could not pull issues. GitHub denied access to issues in this repository.');
		case 'symphony.pullNotFound': return localize('symphony.pullNotFound', 'Could not pull issues. GitHub could not find the repository or issue. For private repositories, sign in with an account that has access.');
		case 'symphony.pullRateLimited': return localize('symphony.pullRateLimited', 'Could not pull issues. GitHub rate limit reached. Try again later.');
		case 'symphony.pullTimedOut': return localize('symphony.pullTimedOut', 'Could not pull issues. The GitHub request timed out. Try again.');
		case 'symphony.pullUnavailable': return localize('symphony.pullUnavailable', 'Could not pull issues. GitHub is unavailable. Check the network connection and the GitHub extension.');
		case 'symphony.pullInvalid': return localize('symphony.pullInvalid', 'Could not pull issues. Check the repository name, issue number and selected labels.');
		case 'symphony.pullConflict': return localize('symphony.pullConflict', 'Could not pull issues. The repository changed. Try again.');
		case 'symphony.pullCancelled': return localize('symphony.pullCancelled', 'Issue pull canceled.');
		case 'symphony.pullResponse': return localize('symphony.pullResponse', 'Could not pull issues. GitHub returned an invalid issue response.');
		case 'symphony.pullIssueLimit': return localize('symphony.pullIssueLimit', 'The pull exceeds 2,000 issues, including closed issues. Narrow the selection with labels.');
		case 'symphony.pullPageLimit': return localize('symphony.pullPageLimit', 'The pull exceeds 100 pages for one issue state. Narrow the selection with labels.');
		case 'symphony.pullFailed': return localize('symphony.pullFailed', 'Could not pull issues. Try again.');
		case 'symphony.planUnfinished': return localize('symphony.planUnfinished', 'The agent paused with unfinished steps. Review the plan in the session before resuming.');
		case 'symphony.reworkLimit': return localize('symphony.reworkLimit', 'Automatic revisions have reached the limit. Review the pull request before resuming.');
		default: return error ?? undefined;
	}
}

function legacyStage(status: SymphonyConversation['status']): SymphonyConversation['stage'] {
	switch (status) {
		case 'pending': return 'todo';
		case 'starting': case 'running': case 'stopping': return 'inProgress';
		case 'paused': case 'blocked': case 'retrying': return 'attention';
		case 'completed': return 'done';
	}
}

function issueUrl(value: string | null | undefined): URI | undefined {
	if (!value) return undefined;
	try {
		const url = new URL(value);
		if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) {
			return URI.parse(url.href);
		}
	} catch { /* A tracker link is optional; keep the rest of the task available. */ }
	return undefined;
}
function explainIssue(error: unknown, saving: boolean): never {
	if (error instanceof CancellationError) throw error;
	if (error instanceof AppServerRemoteError) {
		switch (error.errorName) {
			case 'RequestCancelled': throw new CancellationError();
			case 'GitHubConflict':
			case 'SymphonyConflict':
				throw new Error(localize('symphony.issueConflict', 'The issue or GitHub account changed. Reopen the issue menu to load the latest version.'));
			case 'AccountUnavailable':
			case 'AccountAuthenticationRequired':
			case 'GitHubPermissionDenied':
			case 'GitHubNotFound':
			case 'SymphonyInvalid':
				throw new Error(localize('symphony.issueAccess', 'Check the linked repository and the current GitHub account’s permissions for this issue.'));
			case 'InvalidParams':
				throw new Error(localize('symphony.invalidEdit', 'Check the title, description, labels and assignees.'));
			case 'GitHubRateLimited':
				throw new Error(localize('symphony.issueRateLimit', 'GitHub rate limit reached. Try again later.'));
		}
	}
	throw new Error(saving
		? localize('symphony.issueUpdateFailed', 'Could not confirm all changes. Check the issue on GitHub before trying again.')
		: localize('symphony.issueReadFailed', 'Could not load the issue and permissions from GitHub.'));
}

function explainSubmission(error: unknown, repository?: string): never {
	if (repository && error instanceof AppServerRemoteError) {
		switch (error.errorName) {
			case 'GitHubSubmissionUncertain':
				throw new Error(localize('symphony.publishUncertain', 'GitHub may have created the issue. Check {0} and pull issues. Repeat submissions are blocked to avoid duplicates.', repository));
			case 'AccountUnavailable':
			case 'AccountAuthenticationRequired':
			case 'GitHubPermissionDenied':
			case 'GitHubNotFound':
				throw new Error(localize('symphony.publishAccess', 'Check the GitHub account and permission to create issues in {0}.', repository));
			case 'SymphonyInvalid':
				throw new Error(localize('symphony.publishInvalid', 'Check the project repository, issue title and execution folder.'));
		}
	}
	if (error instanceof AppServerRemoteError && error.errorName === 'SymphonyInvalid') {
		throw new Error(localize('symphony.invalidLocalIssue', 'Check the issue title and the absolute folder path on the App Server host.'));
	}
	return explain(error);
}

function explain(error: unknown): never {
	if (error instanceof AppServerRemoteError) {
		switch (error.errorName) {
			case 'SymphonyUnavailable': throw new Error(localize('symphony.backendUnavailable', 'This host does not support the built-in Symphony scheduler.'));
			case 'SymphonyNotFound': throw new Error(localize('symphony.notFound', 'This source or session no longer exists. Refresh Symphony.'));
			case 'SymphonyConflict': throw new Error(localize('symphony.conflict', 'This command conflicts with an earlier request. Refresh Symphony and try again.'));
			case 'SymphonyInvalid': throw new Error(localize('symphony.invalidSource', 'Check the repository and the execution folder on the App Server host.'));
			case 'SymphonyOperationFailed': throw new Error(localize('symphony.storageFailure', 'Symphony could not save this change. Try again.'));
		}
	}
	throw error;
}
