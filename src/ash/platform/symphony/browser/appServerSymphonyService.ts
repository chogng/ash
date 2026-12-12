import { APP_SERVER_METHODS, type SymphonyConversation as ConversationDto, type SymphonyProjectChange, type SymphonyProjectDto, type SymphonySnapshot as SnapshotDto } from '../../../../../.build/protocol/typescript/index.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { localize } from '../../../nls.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { AppServerRemoteError } from '../../agentHost/common/appServerError.js';
import type { SymphonyIssueSettingChange, SymphonyAutomation, SymphonyTaskTarget, ISymphonyBackend, ISymphonyProjectCatalog, SymphonyConversation, SymphonyControl, SymphonyDisplayOptions, SymphonyProjectDetails, SymphonyProjectRecord, SymphonySnapshot, SymphonySubmitMode, SymphonyPullTarget, SymphonyWorkflow } from '../common/symphonyService.js';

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
		return this.client.capabilities?.contracts.symphonyProjects?.version === 6 ? this.catalog : undefined;
	}
	public async read(): Promise<SymphonySnapshot> { return snapshot(await this.client.request(APP_SERVER_METHODS['symphony/read'], {}).catch(explain)); }
	public async configure(projectId: string, path: string): Promise<void> {
		await this.client.request(APP_SERVER_METHODS['symphony/configure'], { commandId: generateUuid(), projectId, path }).catch(error => {
			if (error instanceof AppServerRemoteError && error.errorName === 'SymphonyInvalid') {
				throw new Error(localize('symphony.invalidWorkflow', 'Check the workflow file path, YAML settings and Markdown template on the App Server host.'));
			}
			return explain(error);
		});
	}
	public async submit(target: SymphonyTaskTarget, title: string, prompt: string, mode?: SymphonySubmitMode, projectId?: string): Promise<SymphonyConversation> {
		return conversation(await this.client.request(APP_SERVER_METHODS['symphony/submit'], { ...target, title, prompt, projectId, commandId: generateUuid(), ...(mode === 'backlog' ? { mode } : {}) }).catch(error => {
			if (error instanceof AppServerRemoteError && error.errorName === 'SymphonyInvalid') {
				throw new Error(localize('symphony.invalidLocalIssue', 'Check the issue title and the absolute folder path on the App Server host.'));
			}
			return explain(error);
		}));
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
	public async enable(workflowId: string, enabled: boolean, settings?: { projectId: string; automation?: SymphonyAutomation; }): Promise<void> {
		await this.client.request(APP_SERVER_METHODS['symphony/enable'], {
			workflowId, enabled, commandId: generateUuid(), projectId: settings?.projectId,
			automation: settings?.automation,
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
			...workflow, tracker, builtin: workflow.builtin ?? false, autoDispatch: workflow.autoDispatch ?? false,
			pullRequested: workflow.pullRequested ?? false, error: workflow.error ?? undefined,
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
		id: value.id, pendingPlanTurnId: value.pendingPlanTurnId, projectId: value.projectId, workflowId: value.workflowId, identifier: value.identifier, title: value.title, status: value.status,
		stage: value.stage ?? legacyStage(value.status), issueUrl: issueUrl(value.issueUrl), issueState: value.issueState ?? undefined,
		assignees: value.assignees, creator: value.creator, parentIssueId: value.parentIssueId, milestone: value.milestone,
		dueAtMs: value.dueAtMs, createdAtMs: value.createdAtMs, updatedAtMs: value.updatedAtMs,
		statusChangedAtMs: value.statusChangedAtMs, completedAtMs: value.completedAtMs,
		labels: value.labels ?? [], priority: value.priority ?? undefined, sessionId: value.sessionId ?? undefined, threadId: value.threadId ?? undefined,
		tokens: value.usage.inputTokens.reported + value.usage.outputTokens.reported, tokensComplete: value.usage.inputTokens.complete && value.usage.outputTokens.complete,
		durationMs: value.durationMs, error: value.error ?? undefined
	};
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
