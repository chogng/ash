import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../base/common/map.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { ArtifactCaller } from '../../../../platform/agentHost/common/appServerApi.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import type { CanvasLibrary } from '../../canvas/common/model/canvasResources.js';
import { IDesignSystemService, type DesignSystemCatalog } from './designSystemService.js';

export type DesignSystemTarget = { readonly kind: 'design' | 'slides'; } & (
	{ readonly draftId: string; } | { readonly sessionId: string; readonly threadId: string; }
);
type DesignSystemChoice = readonly string[] | undefined;
type PrepareDesignSystems = (sessionId: string, threadId: string, signal?: AbortSignal) => Promise<string | undefined>;

interface Selection {
	readonly sessionId: string;
	readonly threadId: string;
	readonly kind: 'design' | 'slides';
	readonly systems: readonly CanvasLibrary[];
	turnId?: string;
}

export const IDesignSystemContextService = createServiceIdentifier<IDesignSystemContextService>('designSystemContextService');
export interface IDesignSystemContextService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeChoice: Event<void>;
	/** Undefined follows the personal default. An empty array explicitly opts out. */
	choice(target: DesignSystemTarget): DesignSystemChoice;
	select(target: DesignSystemTarget, ids: DesignSystemChoice): void;
	capture(target: DesignSystemTarget): PrepareDesignSystems;
	resolve(caller: ArtifactCaller): readonly CanvasLibrary[];
	approvedFor(caller: ArtifactCaller): readonly CanvasLibrary[];
	accept(caller: ArtifactCaller, library: CanvasLibrary): void;
}

const choicePrefix = 'sessions.designSystems.choice.';
export const designSystemSelectionLimit = 4;

function choiceKey(target: DesignSystemTarget): string {
	return choicePrefix + JSON.stringify('draftId' in target ? [target.kind, target.draftId] : [target.kind, target.sessionId, target.threadId]);
}

function turnKey({ artifact, sessionId, threadId, turnId }: ArtifactCaller): string {
	return JSON.stringify([sessionId, threadId, turnId, artifact.kind, artifact.type, artifact.type === 'bound' ? artifact.bindingId : artifact.designSystemGrant]);
}

function unavailable(): Error {
	return new Error(localize('sessions.design.selectionUnavailable', 'A selected design system is unavailable. Choose again before sending.'));
}

function validChoice(ids: unknown): ids is readonly string[] {
	return Array.isArray(ids) && ids.length <= designSystemSelectionLimit && ids.every(id => typeof id === 'string' && isUUID(id)) && new Set(ids).size === ids.length;
}

export function selectedSystems(catalog: DesignSystemCatalog, choice: DesignSystemChoice): readonly CanvasLibrary[] {
	const ids = choice ?? (catalog.defaultId ? [catalog.defaultId] : []);
	return ids.map(id => {
		const system = catalog.systems.find(item => item.library.id === id);
		if (!system) throw unavailable();
		return system.library;
	});
}

/** Store only the user's choice. Capabilities stay in this window and bind to the first host turn that uses them. */
export class DesignSystemContextService extends Disposable implements IDesignSystemContextService {
	declare readonly _serviceBrand: undefined;
	private readonly grants = new LRUCache<string, Selection>(64);
	private readonly approved = new LRUCache<string, readonly CanvasLibrary[]>(64);
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChangeChoice = this.changed.event;

	constructor(
		@IDesignSystemService private readonly profiles: Pick<IDesignSystemService, '_serviceBrand' | 'catalog' | 'load'>,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.WORKSPACE && event.key.startsWith(choicePrefix)) this.changed.fire();
		}));
	}

	protected override disposeCore(): void {
		this.grants.clear();
		this.approved.clear();
		super.disposeCore();
	}

	choice(target: DesignSystemTarget): DesignSystemChoice {
		const raw = this.storage.get(choiceKey(target), StorageScope.WORKSPACE);
		if (raw === undefined) return undefined;
		try {
			const ids: unknown = JSON.parse(raw);
			if (validChoice(ids)) return ids;
		} catch { /* A damaged selection must not expose the default. */ }
		return [];
	}

	select(target: DesignSystemTarget, ids: DesignSystemChoice): void {
		const key = choiceKey(target);
		if (ids === undefined) this.storage.remove(key, StorageScope.WORKSPACE);
		else {
			if (!validChoice(ids)) throw unavailable();
			this.storage.store(key, JSON.stringify(ids), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	capture(target: DesignSystemTarget): PrepareDesignSystems {
		const choice = this.choice(target);
		const current = this.profiles.catalog.get();
		const pending = current || choice?.length === 0 ? undefined : this.profiles.load().catch(() => undefined);
		return async (sessionId, threadId, signal) => {
			signal?.throwIfAborted();
			if (!('draftId' in target) && (target.sessionId !== sessionId || target.threadId !== threadId)) throw unavailable();
			const catalog = current ?? await pending;
			signal?.throwIfAborted();
			if (this.isDisposed || !catalog && choice?.length) throw unavailable();
			const systems = catalog ? selectedSystems(catalog, choice) : [];
			if ('draftId' in target) this.select({ kind: target.kind, sessionId, threadId }, choice);
			if (!systems.length) return undefined;
			const grant = generateUuid();
			this.grants.set(grant, { kind: target.kind, sessionId, threadId, systems });
			return grant;
		};
	}

	resolve(caller: ArtifactCaller): readonly CanvasLibrary[] {
		const { artifact, sessionId, threadId, turnId } = caller;
		if (this.isDisposed || artifact.kind !== 'design' && artifact.kind !== 'slides' || artifact.type === 'bound' && artifact.origin !== 'chat') throw unavailable();
		const approved = this.approvedFor(caller);
		if (artifact.type !== 'create' || !artifact.designSystemGrant) return approved;
		const grant = this.grants.get(artifact.designSystemGrant);
		if (!grant || grant.kind !== artifact.kind || grant.sessionId !== sessionId || grant.threadId !== threadId
			|| grant.turnId !== undefined && grant.turnId !== turnId) throw unavailable();
		grant.turnId = turnId;
		return [...grant.systems, ...approved];
	}

	approvedFor(caller: ArtifactCaller): readonly CanvasLibrary[] {
		return this.approved.get(turnKey(caller)) ?? [];
	}

	accept(caller: ArtifactCaller, library: CanvasLibrary): void {
		if (caller.artifact.kind !== 'design') throw unavailable();
		const selected = this.resolve(caller);
		const key = turnKey(caller);
		this.approved.set(key, [...this.approved.get(key) ?? [], library].slice(-designSystemSelectionLimit));
		if (caller.artifact.type === 'create') {
			const ids = [library, ...selected].slice(0, designSystemSelectionLimit).map(item => item.id);
			this.select({ sessionId: caller.sessionId, threadId: caller.threadId, kind: 'design' }, ids);
		}
	}
}
