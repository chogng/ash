import { APP_SERVER_METHODS } from '../../../../../.build/protocol/typescript/index.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import type { IAgentTurnService } from '../../agentHost/common/agentService.js';
import { AppServerRemoteError } from '../../agentHost/common/appServerError.js';
import type { IWorkflowBackend, IWorkflowDispatchBackend, WorkflowDefinition, WorkflowRecord } from '../common/workflowService.js';

export class AppServerWorkflowService extends Disposable implements IWorkflowBackend {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly taskChanged = this._register(new Emitter<string | undefined>());
	readonly tasks?: IWorkflowDispatchBackend;

	constructor(private readonly client: AppServerProtocolClient, onDidChangeQueue: IAgentTurnService['onDidChangeQueue']) {
		super();
		this._register(client.onStateChange(state => { if (state === 'ready') this.changed.fire(); }));
		this._register(client.onNotification(event => {
			if (event.method === 'workflow/changed') this.changed.fire();
			if (event.method === 'session/changed') this.taskChanged.fire(event.params.sessionId);
			if (event.method === 'symphony/changed') this.taskChanged.fire(undefined);
		}));
		if (client.capabilities?.contracts.workflowDispatch?.version === 1) {
			this._register(onDidChangeQueue(target => this.taskChanged.fire(target?.sessionId)));
			this.tasks = {
				onDidChangeTask: this.taskChanged.event,
				supportsReviewRequests: client.capabilities.contracts.workflowReviewRequests?.version === 1,
				supportsPrGate: client.capabilities.contracts.workflowPrGate?.version === 1,
				supportsActions: client.capabilities.contracts.workflowActions?.version === 1,
				supportsRepair: client.capabilities.contracts.workflowRepair?.version === 1,
				supportsVerification: client.capabilities.contracts.workflowVerification?.version === 1,
				step: client.capabilities.contracts.workflowSteps?.version === 1 ? async request => {
					try {
						await client.request(APP_SERVER_METHODS['workflow/step'], request);
					} catch (error) {
						if (error instanceof AppServerRemoteError && error.errorName === 'CommandConflict') {
							throw new Error(localize('workflow.stepConflict', 'This follow-up already exists or its result changed. Review the latest task before continuing.'));
						}
						throw error;
					} finally {
						this.changed.fire();
					}
				} : undefined,
				activity: workflowId => client.request(APP_SERVER_METHODS['workflow/activity'], { workflowId }),
				dispatch: async request => {
					try {
						return await client.request(APP_SERVER_METHODS['workflow/dispatch'], request);
					} catch (error) {
						if (error instanceof AppServerRemoteError && error.errorName === 'CommandConflict') {
							throw new Error(localize('workflow.dispatchConflict', 'The task or team changed, or the folder is busy. Review the latest state before dispatching.'));
						}
						throw error;
					} finally {
						this.changed.fire();
					}
				},
				dismiss: async (workflowId, commandId) => {
					await client.request(APP_SERVER_METHODS['workflow/dismiss'], { workflowId, commandId });
					this.changed.fire();
				},
			};
		}
	}

	async list(): Promise<readonly WorkflowRecord[]> {
		return (await this.client.request(APP_SERVER_METHODS['workflow/list'], {})).workflows;
	}

	async write(commandId: string, workflowId: string, expectedRevision: number, definition: WorkflowDefinition): Promise<WorkflowRecord> {
		try {
			return await this.client.request(APP_SERVER_METHODS['workflow/write'], {
				commandId, workflowId, expectedRevision,
				definition: { ...definition, projectIds: [...definition.projectIds], targets: [...definition.targets] },
			});
		} catch (error) {
			if (error instanceof AppServerRemoteError && error.errorName === 'CommandConflict') {
				this.changed.fire();
				throw new Error(localize('workflow.conflict', 'Tasks changed in another window. Review the changes and try again.'));
			}
			throw error;
		}
	}
}
