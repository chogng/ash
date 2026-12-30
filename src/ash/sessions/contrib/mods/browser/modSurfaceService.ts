import { addDisposableListener } from '../../../../base/browser/dom.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import type { IModSurfaceService, ModHomeEffect, ModPlacement, ModSlotMount, ModView } from '../../../../workbench/services/extensions/browser/modSurface.js';
import { IExtensionService } from '../../../../workbench/services/extensions/common/extensionService.js';
import type { ISessionGridPane } from '../../../../workbench/services/sessions/browser/sessionGridPane.js';
import { ISessionsPartService } from '../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { ModBand } from './composerBand.js';
import { ModSlots } from './modSlots.js';

export interface ModTarget {
	readonly slot: HTMLElement;
	readonly session?: string;
	readonly thread?: string;
	readonly draft?: string;
	readonly project?: string;
}

/** A mounted view follows its conversation even if the project lookup completes later. */
export function sameModTarget(left: ModTarget | undefined, right: ModTarget | undefined): boolean {
	return left?.slot === right?.slot && left?.session === right?.session && left?.thread === right?.thread && left?.draft === right?.draft;
}

export interface ModViewTargets {
	readonly activeTarget: ModTarget | undefined;
	readonly targets: readonly ModTarget[];
	readonly onDidChangeTargets: Event<void>;
}

export interface ModForeground extends ModViewTargets {
	readonly onDidChangeForeground: Event<void>;
	/** Claim the foreground and return a check for use after asynchronous preparation. */
	beginForeground(): () => boolean;
}

export type ScenePlacement = ModPlacement & { readonly view: Extract<ModView, { kind: 'scenes'; }>; };

interface ModSurfaceHandlers {
	readonly registerHomeEffect: IModSurfaceService['registerHomeEffect'];
	showScenes(placement: ScenePlacement, isCurrent: () => boolean): Promise<void>;
}

/** Window-local placement and ordering shared by native actions and extension callbacks. */
export class ModSurfaceService extends Disposable implements IModSurfaceService, ModForeground {
	declare readonly _serviceBrand: undefined;
	private readonly surfaces = this._register(new ModSlots());
	private readonly band = this._register(new MutableDisposable<DisposableStore>());
	private readonly targetsChanged = this._register(new Emitter<void>());
	readonly onDidChangeTargets = this.targetsChanged.event;
	private readonly foregroundChanged = this._register(new Emitter<void>());
	readonly onDidChangeForeground = this.foregroundChanged.event;
	private surfaceTarget?: ModTarget;
	private revision = 0;
	private nextRequest = 0;
	private foregroundRequest = 0;
	private pending = false;

	constructor(
		private readonly handlers: ModSurfaceHandlers,
		@ISessionsService private readonly views: ISessionsService,
		@ISessionsPartService private readonly part: ISessionsPartService,
		@ILayoutService private readonly layout: ILayoutService,
		@IContextKeyService contexts: IContextKeyService,
		@IExtensionService extensions: IExtensionService,
	) {
		super();
		const dismiss = () => {
			this.revision++;
			this.beginForeground();
			this.surfaces.clear();
			this.surfaceTarget = undefined;
		};
		this._register(registerAction2(class extends Action2 {
			constructor() {
				super({ id: 'sessions.dismissModViews', title: localize2('sessions.mod.dismiss', 'Dismiss Mod Views'), f1: true });
			}
			run() { dismiss(); }
		}));
		// Installed bands retire with their registration. Discard replies from the old catalog.
		this._register(extensions.onDidChange(() => { this.revision++; }));
		this._register(contexts.onDidChangeContext(event => {
			if (event.keys.has(AgentWindowModeContext.key)) dismiss();
		}));
		this._register(autorun(reader => {
			views.activePane.read(reader);
			for (const pane of views.panes.read(reader)) pane.selection.read(reader);
			// Let the sessions grid reconcile its DOM before resolving the target slots.
			if (this.pending) return;
			this.pending = true;
			queueMicrotask(() => {
				this.pending = false;
				if (this.isDisposed) return;
				if ((this.surfaceTarget || this.band.value) && !sameModTarget(this.surfaceTarget, this.activeTarget)) this.clearBands();
				this.targetsChanged.fire();
			});
		}));
	}

	get slots() { return this.surfaces.names; }
	registerSlot(name: `host.${string}`, mount: ModSlotMount) { return this.surfaces.registerSlot(name, mount); }
	registerHomeEffect(effect: ModHomeEffect) { return this.handlers.registerHomeEffect(effect); }

	get activeTarget(): ModTarget | undefined { return this.target(this.views.activePane.get()); }

	get targets(): readonly ModTarget[] {
		return this.views.panes.get().map(pane => this.target(pane)).filter(target => target !== undefined);
	}

	private target(pane: ISessionGridPane | undefined): ModTarget | undefined {
		if (!pane) return undefined;
		const slot = this.part.getViewOfPane(pane)?.element;
		if (!slot) return undefined;
		const selection = pane.selection.get();
		if (selection?.kind === 'untitled') {
			return { slot, draft: selection.session.untitledSessionId, project: selection.session.projectId };
		}
		if (selection?.kind === 'session') {
			return { slot, session: selection.active.session.sessionId, thread: selection.active.threadId };
		}
		return { slot };
	}

	private clearBands(): void {
		this.band.clear();
		this.surfaces.clear();
		this.surfaceTarget = undefined;
	}

	/** A later foreground invocation wins even if an earlier worker replies last. */
	beginForeground(request = ++this.nextRequest): () => boolean {
		this.foregroundRequest = request;
		this.surfaces.clear('pane');
		this.band.clear();
		this.foregroundChanged.fire();
		const pane = this.views.activePane.get();
		const selection = pane?.selection.get();
		return () => !this.isDisposed && this.foregroundRequest === request
			&& this.views.activePane.get() === pane && pane?.selection.get() === selection;
	}

	capture(): ReturnType<IModSurfaceService['capture']> {
		const pane = this.views.activePane.get();
		const selection = pane?.selection.get();
		const revision = this.revision;
		const request = ++this.nextRequest;
		return async placement => {
			if (this.isDisposed || placement.signal.aborted || this.views.activePane.get() !== pane
				|| pane?.selection.get() !== selection || this.revision !== revision) return placement.dismiss();
			const { view } = placement;
			const foreground = !view.slot || view.slot === 'abovePrompt' || view.slot === 'pane';
			if (foreground && request < this.foregroundRequest) return placement.dismiss();
			if (view.kind === 'scenes') return this.handlers.showScenes({ ...placement, view }, this.beginForeground(request));
			if (foreground) this.beginForeground(request);
			const target = this.target(pane);
			if (!sameModTarget(this.surfaceTarget, target)) this.clearBands();
			this.surfaceTarget = target;
			if (view.slot && view.slot !== 'abovePrompt') {
				if (!target) return placement.dismiss();
				return this.surfaces.show(this.layout.mainContainer, target.slot, placement);
			}
			const lifetime = new DisposableStore();
			const close = () => { if (this.band.value === lifetime) this.band.clear(); };
			const band = new ModBand(target?.slot ?? this.layout.mainContainer, placement, close);
			lifetime.add(toDisposable(placement.dismiss));
			lifetime.add(band);
			lifetime.add(addDisposableListener(placement.signal, 'abort', close));
			this.band.value = lifetime;
			return next => band.update(next);
		};
	}
}
