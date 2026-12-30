import { Emitter, type Event } from '../../base/common/event.js';
import { getOrSet } from '../../base/common/map.js';
import { runWhenGlobalIdle, type IdleDeadline } from '../../base/common/async.js';
import {
	Disposable,
	markAsSingleton,
	MutableDisposable,
	type IDisposable,
	toDisposable,
} from '../../base/common/lifecycle.js';
import type { Constructor } from '../../platform/instantiation/common/descriptors.js';
import {
	IInstantiationService,
	type ServicesAccessor,
} from '../../platform/instantiation/common/instantiation.js';
import { IEditorPaneService } from '../services/editor/common/editorPaneService.js';
import { LifecyclePhase, type ILifecycleService } from '../services/lifecycle/common/lifecycle.js';

/** Startup point at which a workbench contribution is instantiated. */
export enum WorkbenchPhase {
	BlockStartup = 1,
	BlockRestore,
	AfterRestored,
	Eventually,
}

/** Construct the contribution on first use of this pane type in a workbench window. */
export interface IOnEditorWorkbenchContributionInstantiation {
	readonly editorTypeId: string;
}

export type WorkbenchContributionInstantiation = WorkbenchPhase | IOnEditorWorkbenchContributionInstantiation;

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
	readonly instantiation: WorkbenchContributionInstantiation;
	readonly factory: WorkbenchContributionFactory;
	readonly order: number;
}

interface EditorRegistrationChange {
	readonly registration: IWorkbenchContributionRegistration;
	readonly added: boolean;
}

/**
 * Realm-wide declarations used to create a separate contribution host for
 * each workbench window.
 */
export class WorkbenchContributionRegistry extends Disposable {
	private readonly editorChanges = this._register(new Emitter<EditorRegistrationChange>());
	private readonly registrations =
		new Map<string, IWorkbenchContributionRegistration>();
	private nextOrder = 1;

	register(
		id: string,
		instantiation: WorkbenchContributionInstantiation,
		factory: WorkbenchContributionFactory,
	): IDisposable {
		const registration = this.add(id, instantiation, factory);
		return toDisposable(() => {
			if (this.registrations.get(id) === registration) {
				this.registrations.delete(id);
				if (typeof instantiation !== 'number') this.editorChanges.fire({ registration, added: false });
			}
		});
	}

	/** Registers a declaration that intentionally lives for the realm. */
	registerStatic(
		id: string,
		instantiation: WorkbenchContributionInstantiation,
		factory: WorkbenchContributionFactory,
	): void {
		this.add(id, instantiation, factory);
	}

	private add(
		id: string,
		instantiation: WorkbenchContributionInstantiation,
		factory: WorkbenchContributionFactory,
	): IWorkbenchContributionRegistration {
		validateContributionId(id);
		if (typeof instantiation === 'number') validateWorkbenchPhase(instantiation);
		else if (typeof instantiation?.editorTypeId !== 'string' || !instantiation.editorTypeId.trim()) {
			throw new TypeError('Expected a non-empty editor type ID');
		}
		if (this.registrations.has(id)) {
			throw new Error(`Workbench contribution is already registered: ${id}`);
		}
		const registration: IWorkbenchContributionRegistration = {
			id,
			instantiation,
			factory,
			order: this.nextOrder++,
		};
		this.registrations.set(id, registration);
		if (typeof instantiation !== 'number') this.editorChanges.fire({ registration, added: true });
		return registration;
	}

	/** Startup phases use a snapshot. Editor registrations can also arrive after startup. */
	createHost(
		accessor: ServicesAccessor,
		onError: WorkbenchContributionErrorHandler = defaultErrorHandler,
		contributionIds?: readonly string[],
		measureConstruction?: WorkbenchContributionMeasurement,
	): WorkbenchContributionHost {
		// Product windows explicitly select their composition from the shared declarations.
		const selection = contributionIds && new Set(contributionIds);
		const registrations = selection === undefined ? [...this.registrations.values()] : [...selection].map(id => {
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
			listener => this.editorChanges.event(change => {
				if (!selection || selection.has(change.registration.id)) listener(change);
			}),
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
	private readonly pendingEditors = new Map<string, Set<IWorkbenchContributionRegistration>>();
	private editorPanes: IEditorPaneService | undefined;
	private didRestoreWorkspace = false;
	private _phase = 0;

	constructor(
		accessor: ServicesAccessor,
		registrations: readonly IWorkbenchContributionRegistration[],
		onError: WorkbenchContributionErrorHandler,
		private readonly measureConstruction?: WorkbenchContributionMeasurement,
		editorChanges?: Event<EditorRegistrationChange>,
	) {
		super();
		this.accessor = accessor;
		this.registrations = registrations;
		this.onError = onError;
		for (const registration of registrations) this.updateEditorRegistration(registration, true);
		if (editorChanges) this._register(editorChanges(({ registration, added }) => this.updateEditorRegistration(registration, added)));
	}

	private updateEditorRegistration(registration: IWorkbenchContributionRegistration, added: boolean): void {
		if (typeof registration.instantiation === 'number') return;
		const { editorTypeId } = registration.instantiation;
		if (!added) {
			const pending = this.pendingEditors.get(editorTypeId);
			pending?.delete(registration);
			if (!pending?.size) this.pendingEditors.delete(editorTypeId);
			return;
		}
		getOrSet(this.pendingEditors, editorTypeId, new Set()).add(registration);
		if (this._phase) this.watchEditorPanes();
	}

	private watchEditorPanes(): void {
		if (!this.pendingEditors.size) return;
		if (!this.editorPanes) {
			this.editorPanes = this.accessor.get(IEditorPaneService);
			this._register(this.editorPanes.onWillInstantiateEditorPane(({ typeId }) => this.activateEditorContributions(typeId)));
		}
		for (const typeId of this.pendingEditors.keys()) {
			if (this.editorPanes.didInstantiateEditorPane(typeId)) this.activateEditorContributions(typeId);
		}
	}

	private activateEditorContributions(typeId: string): void {
		const pending = this.pendingEditors.get(typeId);
		if (!pending) return;
		// Consume the batch before a constructor can open another pane of the same type.
		this.pendingEditors.delete(typeId);
		for (const registration of pending) this.safeCreateContribution(registration);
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
			if (next === WorkbenchPhase.BlockStartup) this.watchEditorPanes();
			const registrations = this.registrations.filter(registration => registration.instantiation === next);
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

	private safeCreateContribution({ id, instantiation, factory }: IWorkbenchContributionRegistration): void {
		if (this.isDisposed) return;
		const phase = typeof instantiation === 'number' ? instantiation : 'editor';
		try {
			const contribution = this._register(this.measureConstruction && (phase === WorkbenchPhase.BlockStartup || phase === WorkbenchPhase.BlockRestore)
				? this.measureConstruction(id, phase, () => factory(this.accessor))
				: factory(this.accessor));
			this.instances.push({ id, contribution });
			if (this.didRestoreWorkspace) void this.notifyWorkspaceRestored(id, contribution);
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
			if (this.isDisposed) return;
			await this.notifyWorkspaceRestored(id, contribution);
		}
		this.didRestoreWorkspace = true;
	}

	private async notifyWorkspaceRestored(id: string, contribution: IWorkbenchContribution): Promise<void> {
		try {
			await contribution.onWorkspaceRestored?.();
		} catch (error) {
			this.onError(error, id);
		}
	}
}

/** Realm-wide workbench contribution declarations. */
export const WorkbenchContributionsRegistry =
	markAsSingleton(new WorkbenchContributionRegistry());

/**
 * Registers a process-lifetime contribution factory for custom window assembly.
 *
 * Contribution modules should call this during module evaluation, before a
 * workbench host is created.
 */
export function registerWorkbenchContribution(
	id: string,
	instantiation: WorkbenchContributionInstantiation,
	factory: WorkbenchContributionFactory,
): void {
	WorkbenchContributionsRegistry.registerStatic(id, instantiation, factory);
}

/** Declares a contribution whose constructor dependencies come from the owning window. */
export function registerWorkbenchContribution2(
	id: string,
	ctor: Constructor<IWorkbenchContribution>,
	instantiation: WorkbenchContributionInstantiation,
): void {
	WorkbenchContributionsRegistry.registerStatic(id, instantiation, accessor =>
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
