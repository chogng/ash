import { localize } from '../../../nls.js';
import { AppServerRemoteError } from '../../agentHost/common/appServerError.js';
import { APP_SERVER_METHODS } from '../../../../../.build/protocol/typescript/index.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import type { Automation, AutomationDefinition, AutomationRun, AutomationRunResult, AutomationSchedule, AutomationStatus, IAutomationBackendService } from '../common/automation.js';

export class AppServerAutomationService extends Disposable implements IAutomationBackendService {
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;

	constructor(private readonly client: AppServerProtocolClient) {
		super();
		this._register(client.onStateChange(state => { if (state === 'ready') { this.changed.fire(); } }));
		this._register(client.onNotification(notification => {
			if (notification.method === 'automation/changed') { this.changed.fire(); }
		}));
	}

	public get supportsPullRequestFollowUp(): boolean {
		return this.client.capabilities?.contracts?.automationConditions?.version === 1;
	}

	public get supportsAgentMerge(): boolean {
		return this.client.capabilities?.contracts?.agentMerge?.version === 1;
	}

	public get supportsWorkflowSchedules(): boolean {
		return this.client.capabilities?.contracts?.workflowSchedules?.version === 1;
	}

	private get workflowScope() {
		return this.supportsWorkflowSchedules ? { includeWorkflows: true } : {};
	}

	public get supportsChatSchedules(): boolean {
		return this.client.capabilities?.contracts?.chatSchedules?.version === 1;
	}

	private scheduleForHost(schedule: AutomationSchedule) {
		// Older hosts silently ignore unknown fields on interval and weekly schedules.
		if ((schedule.type === 'manual' || schedule.type === 'monthly' || ('range' in schedule && schedule.range))
			&& this.client.capabilities?.contracts?.automationSchedules?.version !== 1) {
			throw new Error(localize('automations.scheduleUnavailable', 'Update the connected host to use this schedule.'));
		}
		return schedule.type === 'weekly' ? { ...schedule, weekdays: [...schedule.weekdays] } : schedule;
	}

	public async list(): Promise<readonly Automation[]> {
		const params = this.supportsChatSchedules ? { includeChat: true, ...this.workflowScope } : {};
		return (await this.client.request(APP_SERVER_METHODS['automation/list'], params).catch(explain)).automations;
	}

	public async save(id: string, revision: number, definition: AutomationDefinition, status: AutomationStatus): Promise<Automation> {
		if (definition.reasoningEffort !== undefined && this.client.capabilities?.contracts?.automationReasoningEffort?.version !== 1) {
			throw new Error(localize('automations.effortUnavailable', 'Update the connected host to set reasoning effort for scheduled tasks.'));
		}
		if (definition.session.type === 'workflow' && !this.supportsWorkflowSchedules) {
			throw new Error(localize('automations.workflowUnavailable', 'This host does not support scheduled delivery to this destination.'));
		}
		if (definition.session.type === 'newChat' && !this.supportsChatSchedules) {
			return Promise.reject(new Error(localize('automations.chatHostUnavailable', 'Chat schedules require a connected host that supports them.')));
		}
		if (definition.condition && (!this.supportsPullRequestFollowUp || definition.condition.agentMerge && !this.supportsAgentMerge)) {
			return Promise.reject(new Error(localize('automations.followUpUnavailable', 'PR follow-up requires a backend that supports conditional execution. Update or reconnect to the owning host.')));
		}
		const schedule = this.scheduleForHost(definition.schedule);
		return this.client.request(APP_SERVER_METHODS['automation/write'], { id, expectedRevision: revision, commandId: generateUuid(), definition: { ...definition, schedule }, status }).catch(explain);
	}

	public async delete(id: string, revision: number): Promise<void> {
		await this.client.request(APP_SERVER_METHODS['automation/delete'], { ...this.workflowScope, id, expectedRevision: revision }).catch(explain);
	}

	public run(id: string): Promise<AutomationRun> {
		return this.client.request(APP_SERVER_METHODS['automation/run'], { ...this.workflowScope, id, commandId: generateUuid() }).catch(explain);
	}

	public async runs(id: string): Promise<readonly AutomationRun[]> {
		return (await this.client.request(APP_SERVER_METHODS['automation/runs'], { ...this.workflowScope, id, limit: 50 }).catch(explain)).runs;
	}

	public getRun(runId: string): Promise<AutomationRun> {
		return this.client.request(APP_SERVER_METHODS['automation/run/read'], { ...this.workflowScope, runId }).catch(explain);
	}

	public stop(runId: string): Promise<AutomationRun> {
		return this.client.request(APP_SERVER_METHODS['automation/stop'], { ...this.workflowScope, runId }).catch(explain);
	}

	public async preview(schedule: AutomationSchedule): Promise<readonly number[]> {
		const value = this.scheduleForHost(schedule);
		return (await this.client.request(APP_SERVER_METHODS['automation/preview'], { schedule: value }).catch(explain)).occurrences;
	}

	public async readResult(run: AutomationRun): Promise<AutomationRunResult> {
		if (run.definition.session.type === 'workflow') {
			const output = run.workflowTarget ? localize('automations.deliveryReceived', 'Delivered. Open the chat to check progress and review the result.') : run.message ?? '';
			return { output, files: [] };
		}
		if (!run.sessionId || !run.threadId || !run.turnId) return { output: '', files: [] };
		const source = { sessionId: run.sessionId, threadId: run.threadId };
		const result = await this.client.request(APP_SERVER_METHODS['session/thread/read'], source);
		const turn = result.thread.turns.find(turn => turn.turnId === run.turnId);
		const output = turn?.items.flatMap(item => item.type === 'agentMessage' && (item.phase === 'final_answer' || item.phase == null) ? [item.text] : []).join('\n\n') ?? '';
		if (run.definition.session.type === 'newChat') return { output, files: [] };
		// A continued conversation may contain many runs. Never attribute another Turn's output or files to this run.
		let files: AutomationRunResult['files'];
		try {
			const changes = await this.client.request(APP_SERVER_METHODS['turnChanges/list'], source);
			const collected: NonNullable<AutomationRunResult['files']>[number][] = [];
			for (const change of changes.changeSets.filter(change => change.turnId === run.turnId)) {
				const details = await this.client.request(APP_SERVER_METHODS['turnChanges/read'], { ...source, changeSetId: change.changeSetId });
				collected.push(...details.files.map(file => ({ path: file.path, kind: file.kind, additions: file.additions, deletions: file.deletions })));
			}
			files = collected;
		} catch {
			// Keep the Agent's result readable when its separate file-change ledger is unavailable.
			files = undefined;
		}
		return { output, files };
	}
}

function explain(error: unknown): never {
	if (error instanceof AppServerRemoteError) {
		switch (error.errorName) {
			case 'AutomationConflict': throw new Error(localize('automations.remoteConflict', 'This task changed in another window. Select it again to reload it.'));
			case 'AutomationBusy': throw new Error(localize('automations.remoteBusy', 'This task still has an unfinished run. Stop it or wait for it to finish.'));
			case 'AutomationNotFound': throw new Error(localize('automations.remoteNotFound', 'This task no longer exists. Refresh the list.'));
			case 'AutomationUnavailable': throw new Error(localize('automations.remoteUnavailable', 'The execution host does not support tasks.'));
			case 'InvalidParams': throw new Error(localize('automations.remoteInvalid', 'Check the instructions, schedule and execution settings.'));
		}
	}
	throw error;
}
