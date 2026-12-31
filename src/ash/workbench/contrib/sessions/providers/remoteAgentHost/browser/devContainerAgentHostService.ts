import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { disposableTimeout, raceCancellationError, timeout } from '../../../../../../base/common/async.js';
import { canceled } from '../../../../../../base/common/errors.js';
import type { Event } from '../../../../../../base/common/event.js';
import { combinedDisposable, Disposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, observableValue, type IObservable } from '../../../../../../base/common/observable.js';
import { IAgentSessionService } from '../../../../../../platform/agentHost/common/agentService.js';
import { type SessionRuntimeRequest, type SessionRuntimeResult } from '../../../../../../platform/agentHost/common/agent.js';
import { localize } from '../../../../../../nls.js';
import { IDevContainerAgentHostService } from '../../../common/devContainerAgentHostService.js';
import type { IAgentHostSessionsProvider } from '../../../common/agentHostSessionsProvider.js';
import type { SessionExecutionTarget } from '../../../../../services/sessions/common/workspaceSelection.js';

export class DevContainerAgentHostService extends Disposable implements IDevContainerAgentHostService {
	declare readonly _serviceBrand: undefined;
	private readonly engineAvailability = observableValue<boolean | undefined>(this, undefined);
	private observingEngine = false;
	private readonly preparations = new Map<string, {
		readonly promise: Promise<SessionExecutionTarget>;
		readonly cancellation: CancellationTokenSource;
		waiters: number;
		settled: boolean;
	}>();

	constructor(@IAgentSessionService private readonly sessions: IAgentSessionService) {
		super();
		this._register(toDisposable(() => {
			for (const entry of this.preparations.values()) entry.cancellation.dispose(true);
			this.preparations.clear();
		}));
	}
	private async invoke(request: SessionRuntimeRequest, token: CancellationToken): Promise<SessionRuntimeResult> {
		if (this.isDisposed || token.isCancellationRequested) { throw canceled(); }
		if (!this.sessions.invokeRuntime) { throw new Error(localize('sessions.devContainer.unavailable', 'The Dev Container Provider is unavailable.')); }
		const controller = new AbortController();
		using cancellation = token.onCancellationRequested(() => controller.abort());
		try {
			const result = await raceCancellationError(this.sessions.invokeRuntime('ash.dev-containers', request, controller.signal), token);
			if (this.isDisposed || token.isCancellationRequested) { throw canceled(); }
			return result;
		} catch (error) {
			if (token.isCancellationRequested) { throw canceled(); }
			throw error;
		}
	}
	async getTargets(token: CancellationToken): Promise<readonly SessionExecutionTarget[]> {
		const result = await this.invoke({ operation: 'list' }, token);
		return result.type === 'targets' ? result.targets.filter(target => target.type === 'provider' && target.providerId === 'ash.dev-containers') : [];
	}
	async isAvailable(workspace: string, token: CancellationToken): Promise<boolean> {
		if (this.isDisposed || token.isCancellationRequested) throw canceled();
		if (!this.sessions.invokeRuntime) return false;
		const result = await this.invoke({ workspace, operation: 'probe' }, token);
		return result.type === 'availability' && result.available;
	}
	async waitForAvailability(workspace: string, available: boolean, token: CancellationToken): Promise<boolean | undefined> {
		if (!this.sessions.invokeRuntime) return undefined;
		const result = await this.invoke({ operation: 'waitForAvailability', workspace, available }, token);
		return result.type === 'availability' ? result.available : undefined;
	}

	observeEngineAvailability(connection: IAgentHostSessionsProvider['connectionStatus'], onDidChangeProvider: Event<void>): IObservable<boolean | undefined> | undefined {
		if (this.isDisposed || !this.sessions.canObserveRuntimeEngineAvailability?.()) return undefined;
		if (!this.observingEngine) {
			this.observingEngine = true;
			// Owned by the window's host scope. Changing projects only changes the consumer.
			const observation = this._register(new MutableDisposable());
			const refresh = (): void => {
				observation.clear();
				if (connection.get() !== 'connected' || !this.sessions.canObserveRuntimeEngineAvailability?.()) {
					this.engineAvailability.set(undefined, undefined);
					return;
				}
				const cancellation = new CancellationTokenSource();
				observation.value = toDisposable(() => cancellation.dispose(true));
				void this.watchEngine(cancellation.token, onDidChangeProvider);
			};
			this._register(autorun(reader => {
				connection.read(reader);
				refresh();
			}));
		}
		return this.engineAvailability;
	}

	async checkWorkspaceConfiguration(workspace: string, token: CancellationToken): Promise<boolean | undefined> {
		if (!this.sessions.canObserveRuntimeEngineAvailability?.()) return undefined;
		const result = await this.invoke({ operation: 'checkWorkspaceConfiguration', workspace }, token);
		return result.type === 'availability' ? result.available : undefined;
	}

	private async watchEngine(token: CancellationToken, onDidChangeProvider: Event<void>): Promise<void> {
		let available: boolean | undefined;
		while (!token.isCancellationRequested) {
			try {
				using request = new CancellationTokenSource(token);
				using deadline = disposableTimeout(() => request.cancel(), 60_000);
				const result = await this.invoke(available === undefined ? { operation: 'observeEngineAvailability' }
					: { operation: 'observeEngineAvailability', available }, request.token);
				if (token.isCancellationRequested) return;
				if (result.type !== 'availability') {
					this.engineAvailability.set(undefined, undefined);
					return;
				}
				available = result.available;
				this.engineAvailability.set(available, undefined);
			} catch {
				if (token.isCancellationRequested) return;
				available = undefined;
				this.engineAvailability.set(undefined, undefined);
				const delay = timeout(30_000);
				const wake = combinedDisposable(token.onCancellationRequested(delay.cancel), onDidChangeProvider(delay.cancel));
				try {
					await delay;
				} catch {
					// Retry early on provider changes.
				} finally {
					wake.dispose();
				}
			}
		}
	}
	async connect(workspace: string, token: CancellationToken): Promise<SessionExecutionTarget> {
		if (this.isDisposed || token.isCancellationRequested) throw canceled();
		let entry = this.preparations.get(workspace);
		if (!entry) {
			const cancellation = new CancellationTokenSource();
			const promise = this.prepare(workspace, cancellation.token);
			entry = { promise, cancellation, waiters: 0, settled: false };
			this.preparations.set(workspace, entry);
			const owned = entry;
			const finish = (): void => {
				owned.settled = true;
				cancellation.dispose();
				if (this.preparations.get(workspace) === owned) this.preparations.delete(workspace);
			};
			void promise.then(finish, finish);
		}
		entry.waiters++;
		try {
			const target = await raceCancellationError(entry.promise, token);
			if (this.isDisposed || token.isCancellationRequested) throw canceled();
			return target;
		} finally {
			entry.waiters--;
			if (!entry.settled && entry.waiters === 0) {
				// Cancellation belongs to the shared operation only after its final caller leaves.
				if (this.preparations.get(workspace) === entry) this.preparations.delete(workspace);
				entry.cancellation.cancel();
			}
		}
	}

	private async prepare(workspace: string, token: CancellationToken): Promise<SessionExecutionTarget> {
		const result = await this.invoke({ workspace, operation: 'prepare' }, token);
		if (result.type !== 'target' || result.target.type !== 'provider' || result.target.providerId !== 'ash.dev-containers') {
			throw new Error(localize('sessions.devContainer.invalidTarget', 'The Dev Container Provider returned an invalid execution target.'));
		}
		return result.target;
	}
	async stopContainer(workspace: string, token: CancellationToken): Promise<void> { await this.invoke({ workspace, operation: 'stop' }, token); }
	async removeContainer(workspace: string, token: CancellationToken): Promise<void> { await this.invoke({ workspace, operation: 'remove' }, token); }
}
