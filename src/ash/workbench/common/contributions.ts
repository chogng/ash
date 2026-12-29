import { runWhenGlobalIdle, type IdleDeadline } from '../../base/common/async.js';
import {
	Disposable,
	MutableDisposable,
	type IDisposable,
	toDisposable,
} from '../../base/common/lifecycle.js';
import type { Constructor } from '../../platform/instantiation/common/descriptors.js';
import {
	IInstantiationService,
	type ServicesAccessor,
} from '../../platform/instantiation/common/instantiation.js';
import { LifecyclePhase, type ILifecycleService } from '../services/lifecycle/common/lifecycle.js';

/** Startup point at which a workbench contribution is instantiated. */
export enum WorkbenchPhase {
	BlockStartup = 1,
	BlockRestore,
	AfterRestored,
	Eventually,
}

const contributionPhases = {
	[LifecyclePhase.Starting]: WorkbenchPhase.BlockStartup,
	[LifecyclePhase.Ready]: WorkbenchPhase.BlockRestore,
	[LifecyclePhase.Restored]: WorkbenchPhase.AfterRestored,
	[LifecyclePhase.Eventually]: WorkbenchPhase.Eventually,
};

/**
 * A window-scoped feature created and owned by the workbench.
 *
 * Implementations should install their listeners and projections during
 * construction and release all window-owned state from `dispose`.
 */
export interface IWorkbenchContribution extends IDisposable {
	onWorkspaceRestored?(): Promise<void> | void;
}

/** Creates one contribution from the services of a workbench window. */
export type WorkbenchContributionFactory =
	(accessor: ServicesAccessor) => IWorkbenchContribution;

export type BlockingWorkbenchPhase = WorkbenchPhase.BlockStartup | WorkbenchPhase.BlockRestore;

/** Measures synchronous construction on the owning host's clock. */
export type WorkbenchContributionMeasurement = (
	id: string,
	phase: BlockingWorkbenchPhase,
	create: () => IWorkbenchContribution,
) => IWorkbenchContribution;

interface IWorkbenchContributionRegistration {
	readonly id: string;
	readonly phase: WorkbenchPhase;
	readonly factory: WorkbenchContributionFactory;
	readonly order: number;
}

/**
 * Realm-wide declarations used to create a separate contribution host for
 * each workbench window.
 */
export class WorkbenchContributionRegistry {
	private readonly registrations =
		new Map<string, IWorkbenchContributionRegistration>();
	private nextOrder = 1;

	register(
		id: string,
		phase: WorkbenchPhase,
		factory: WorkbenchContributionFactory,
	): IDisposable {
		const registration = this.add(id, phase, factory);
		return toDisposable(() => {
			if (this.registrations.get(id) === registration) {
				this.registrations.delete(id);
			}
		});
	}

	/** Registers a declaration that intentionally lives for the realm. */
	registerStatic(
		id: string,
		phase: WorkbenchPhase,
		factory: WorkbenchContributionFactory,
	): void {
		this.add(id, phase, factory);
	}

	private add(
		id: string,
		phase: WorkbenchPhase,
		factory: WorkbenchContributionFactory,
	): IWorkbenchContributionRegistration {
		validateContributionId(id);
		validateWorkbenchPhase(phase);
		if (this.registrations.has(id)) {
			throw new Error(`Workbench contribution is already registered: ${id}`);
		}
		const registration: IWorkbenchContributionRegistration = {
			id,
			phase,
			factory,
			order: this.nextOrder++,
		};
		this.registrations.set(id, registration);
		return registration;
	}

	/**
	 * Creates a window host from the contributions registered at this moment.
	 */
	createHost(
		accessor: ServicesAccessor,
		onError: WorkbenchContributionErrorHandler = defaultErrorHandler,
		contributionIds?: readonly string[],
		measureConstruction?: WorkbenchContributionMeasurement,
	): WorkbenchContributionHost {
		// Product windows explicitly select their composition from the shared declarations.
		const registrations = contributionIds === undefined ? [...this.registrations.values()] : [...new Set(contributionIds)].map(id => {
			const registration = this.registrations.get(id);
			if (!registration) {
				throw new Error(`Unknown workbench contribution: ${id}`);
			}
			return registration;
		});
		return new WorkbenchContributionHost(
			accessor,
			registrations.sort(
				(left, right) => left.order - right.order,
			),
			onError,
			measureConstruction,
		);
	}
}

/** Receives an isolated contribution construction failure. */
export type WorkbenchContributionErrorHandler = (
	error: unknown,
	contributionId: string,
) => void;

/**
 * Owns the contribution instances of one workbench window and advances their
 * startup phases monotonically.
 */
export class WorkbenchContributionHost extends Disposable {
	private readonly accessor: ServicesAccessor;
	private readonly registrations:
		readonly IWorkbenchContributionRegistration[];
	private readonly onError: WorkbenchContributionErrorHandler;
	private readonly idle = this._register(new MutableDisposable<IDisposable>());
	private pendingRestored = Promise.resolve();
	private pendingEventually = Promise.resolve();
	private readonly instances: { readonly id: string; readonly contribution: IWorkbenchContribution; }[] = [];
	private _phase = 0;

	constructor(
		accessor: ServicesAccessor,
		registrations: readonly IWorkbenchContributionRegistration[],
		onError: WorkbenchContributionErrorHandler,
		private readonly measureConstruction?: WorkbenchContributionMeasurement,
	) {
		super();
		this.accessor = accessor;
		this.registrations = registrations;
		this.onError = onError;
	}

	get phase(): WorkbenchPhase | undefined {
		return this._phase === 0
			? undefined
			: this._phase as WorkbenchPhase;
	}

	start(lifecycle: ILifecycleService): void {
		this._register(lifecycle.onDidChangePhase(phase => { void this.advance(contributionPhases[phase]); }));
		void this.advance(contributionPhases[lifecycle.phase]);
	}

	/** Blocking phases finish synchronously. Later phases resolve after the last idle batch. */
	advance(phase: WorkbenchPhase): Promise<void> {
		validateWorkbenchPhase(phase);
		if (phase < this._phase) throw new Error('Workbench contribution phases cannot move backwards');
		while (!this.isDisposed && this._phase < phase) {
			const next = ++this._phase;
			const registrations = this.registrations.filter(registration => registration.phase === next);
			if (next === WorkbenchPhase.AfterRestored) {
				this.pendingRestored = this.doInstantiateWhenIdle(registrations, next);
			} else if (next === WorkbenchPhase.Eventually) {
				this.pendingEventually = this.pendingRestored.then(() => this.doInstantiateWhenIdle(registrations, next));
			} else {
				for (const registration of registrations) this.safeCreateContribution(registration);
			}
		}
		return phase === WorkbenchPhase.Eventually ? this.pendingEventually : this.pendingRestored;
	}

	private doInstantiateWhenIdle(registrations: readonly IWorkbenchContributionRegistration[], phase: WorkbenchPhase): Promise<void> {
		if (this.isDisposed || !registrations.length) return Promise.resolve();
		const forcedTimeout = phase === WorkbenchPhase.Eventually ? 3000 : 500;
		return new Promise<void>((resolve, reject) => {
			let index = 0;
			const instantiateSome = (deadline: IdleDeadline) => {
				try {
					// A timed-out requestIdleCallback reports timeRemaining() === 0. Give that
					// forced turn a bounded wall-clock slice so cheap contributions do not stall
					// one forcedTimeout each while expensive ones still yield.
					const timedOutSliceEnd = deadline.didTimeout ? currentTimeMs() + TIMED_OUT_IDLE_SLICE_MS : undefined;
					while (!this.isDisposed && index < registrations.length) {
						this.safeCreateContribution(registrations[index++]!);
						if (this.isDisposed) return;
						const sliceExhausted = timedOutSliceEnd !== undefined
							? currentTimeMs() >= timedOutSliceEnd
							: deadline.timeRemaining() < 1;
						if (index < registrations.length && sliceExhausted) {
							handle.dispose();
							handle = runWhenGlobalIdle(instantiateSome, forcedTimeout);
							return;
						}
					}
					this.idle.clear();
				} catch (error) {
					reject(error);
					this.idle.clear();
				}
			};
			let handle = runWhenGlobalIdle(instantiateSome, forcedTimeout);
			this.idle.value = toDisposable(() => {
				handle.dispose();
				resolve();
			});
		});
	}

	private safeCreateContribution({ id, phase, factory }: IWorkbenchContributionRegistration): void {
		try {
			const contribution = this._register(this.measureConstruction && (phase === WorkbenchPhase.BlockStartup || phase === WorkbenchPhase.BlockRestore)
				? this.measureConstruction(id, phase, () => factory(this.accessor))
				: factory(this.accessor));
			this.instances.push({ id, contribution });
			if ('mark' in performance && typeof performance.mark === 'function') {
				performance.mark('code/didCreateWorkbenchContribution/' + phase + '/' + id);
			}
		} catch (error) {
			this.onError(error, id);
		}
	}

	async workspaceRestored(): Promise<void> {
		await this.pendingRestored;
		if (this.isDisposed) return;
		for (const { id, contribution } of this.instances) {
			try {
				await contribution.onWorkspaceRestored?.();
			} catch (error) {
				this.onError(error, id);
			}
		}
	}
}

/** Realm-wide workbench contribution declarations. */
export const WorkbenchContributionsRegistry =
	new WorkbenchContributionRegistry();

/**
 * Registers a process-lifetime contribution factory for custom window assembly.
 *
 * Contribution modules should call this during module evaluation, before a
 * workbench host is created.
 */
export function registerWorkbenchContribution(
	id: string,
	phase: WorkbenchPhase,
	factory: WorkbenchContributionFactory,
): void {
	WorkbenchContributionsRegistry.registerStatic(id, phase, factory);
}

/** Declares a contribution whose constructor dependencies come from the owning window. */
export function registerWorkbenchContribution2(
	id: string,
	ctor: Constructor<IWorkbenchContribution>,
	phase: WorkbenchPhase,
): void {
	WorkbenchContributionsRegistry.registerStatic(id, phase, accessor =>
		accessor.get(IInstantiationService).createInstance(ctor));
}

function validateContributionId(id: string): void {
	if (!/^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(id)) {
		throw new TypeError(`Invalid workbench contribution ID: ${id}`);
	}
}

function validateWorkbenchPhase(phase: WorkbenchPhase): void {
	if (
		!Number.isInteger(phase) ||
		phase < WorkbenchPhase.BlockStartup ||
		phase > WorkbenchPhase.Eventually
	) {
		throw new TypeError(`Invalid workbench phase: ${phase}`);
	}
}

const TIMED_OUT_IDLE_SLICE_MS = 8;

function currentTimeMs(): number {
	return typeof performance !== 'undefined' && typeof performance.now === 'function'
		? performance.now()
		: Date.now();
}

function defaultErrorHandler(
	error: unknown,
	contributionId: string,
): void {
	console.error(
		`Unable to create workbench contribution '${contributionId}'`,
		error,
	);
}
