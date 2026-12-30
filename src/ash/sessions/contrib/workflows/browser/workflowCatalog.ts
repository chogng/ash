import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { IWorkflowDispatchBackend, WorkflowActivity, WorkflowDefinition, WorkflowRecord } from '../../../../platform/workflows/common/workflowService.js';

export const WorkflowOverviewId = 'sessions.workflowOverview';
export const IWorkflowCatalog = createServiceIdentifier<IWorkflowCatalog>('workflowCatalog');

export interface IWorkflowCatalog {
	readonly _serviceBrand: undefined;
	readonly tasks?: IWorkflowDispatchBackend;
	readonly activity: IObservable<(WorkflowActivity & { workflowId: string; }) | undefined>;
	watch(record: WorkflowRecord, receive?: (activity: WorkflowActivity) => void): IDisposable;
	readonly records: IObservable<readonly WorkflowRecord[]>;
	write(definition: WorkflowDefinition, previous: WorkflowRecord): Promise<WorkflowRecord>;
}

export function mainWorkflow(records: readonly WorkflowRecord[], thread: { sessionId: string; threadId: string; } | undefined): WorkflowRecord | undefined {
	return thread && records.find(record => !isBackgroundWorkflow(record) && record.sessionId === thread.sessionId && record.threadId === thread.threadId);
}

export function isBackgroundWorkflow(record: WorkflowRecord): boolean {
	return /^auto:[0-9a-f]{64}$/.test(record.workflowId);
}

export class WorkflowCatalog extends Disposable implements IWorkflowCatalog {
	declare readonly _serviceBrand: undefined;
	readonly records = observableValue<readonly WorkflowRecord[]>(this, []);
	private generation = 0;
	readonly activity = observableValue<(WorkflowActivity & { workflowId: string; }) | undefined>(this, undefined);
	get tasks(): IWorkflowDispatchBackend | undefined { return this.connection.workflows?.tasks; }

	/** One active coordinator. Keep the inbox alive even when the task overview is hidden. */
	watch(record: WorkflowRecord, receive?: (activity: WorkflowActivity) => void): IDisposable {
		const frame = new DisposableStore();
		const tasks = this.tasks;
		if (!tasks) return frame;
		const { workflowId, definition } = record;
		let generation = 0;
		const refresh = async () => {
			const current = ++generation;
			const activity = await tasks.activity(workflowId);
			if (!frame.isDisposed && generation === current) {
				if (receive) return receive(activity);
				const next = { ...activity, workflowId };
				if (JSON.stringify(next) !== JSON.stringify(this.activity.get())) this.activity.set(next, undefined);
			}
		};
		const load = () => { void refresh().catch(error => { if (!frame.isDisposed) this.notifications.error(error); }); };
		const scheduler = frame.add(new RunOnceScheduler(load, 200));
		frame.add(tasks.onDidChangeTask(id => {
			if (definition.targets.some(target => target.type === 'issue' ? id === undefined : target.sessionId === id)
				&& !scheduler.isScheduled()) scheduler.schedule();
		}));
		load();
		return frame;
	}

	constructor(
		@IAgentConnection private readonly connection: Pick<IAgentConnection, '_serviceBrand' | 'workflows'>,
		@INotificationService private readonly notifications: Pick<INotificationService, '_serviceBrand' | 'error'>,
	) {
		super();
		if (connection.workflows) {
			const invalidate = () => { void this.refresh().catch(error => notifications.error(error)); };
			this._register(connection.workflows.onDidChange(invalidate));
			invalidate();
		}
	}

	private async refresh(): Promise<void> {
		const generation = ++this.generation;
		const records = await this.connection.workflows?.list() ?? [];
		if (!this.isDisposed && generation === this.generation) this.records.set(records, undefined);
	}

	async write(definition: WorkflowDefinition, previous: WorkflowRecord): Promise<WorkflowRecord> {
		const saved = await this.connection.workflows!.write(generateUuid(), previous.workflowId, previous.revision, definition);
		if (!this.isDisposed) {
			const records = this.records.get();
			if (!records.some(record => record.workflowId === saved.workflowId && record.revision >= saved.revision)) {
				this.generation++;
				this.records.set([saved, ...records.filter(record => record.workflowId !== saved.workflowId)], undefined);
			}
		}
		return saved;
	}
}
