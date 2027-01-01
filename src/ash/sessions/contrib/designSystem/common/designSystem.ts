import type { Event } from '../../../../base/common/event.js';
import type { IObservable } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import type { ArtifactCaller } from '../../../../platform/agentHost/common/appServerApi.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { CanvasLibrary } from '../../canvas/common/model/canvasResources.js';

export interface DesignSystemSource {
	readonly name: string;
	readonly tokens: unknown;
	readonly guidance?: string;
}

export interface DesignSystem {
	readonly library: CanvasLibrary;
	readonly source: DesignSystemSource;
}

export interface DesignSystemCatalog {
	readonly systems: readonly DesignSystem[];
	readonly defaultId?: string;
}

export const IDesignSystemService = createServiceIdentifier<IDesignSystemService>('designSystemService');
export interface IDesignSystemService {
	readonly _serviceBrand: undefined;
	readonly catalog: IObservable<DesignSystemCatalog | undefined>;
	load(refresh?: boolean): Promise<DesignSystemCatalog>;
	save(source: DesignSystemSource, replacing?: CanvasLibrary, signal?: AbortSignal): Promise<DesignSystem>;
	remove(library: CanvasLibrary): Promise<void>;
	setDefault(library: CanvasLibrary | undefined): Promise<void>;
}

export function designSystemChanged(): Error {
	return new Error(localize('sessions.design.systemChanged', 'This design system changed or was removed. Refresh and try again.'));
}

/** The item reviewed in a picker can be replaced in a different window while it is open. */
export function checkDesignSystemVersion(catalog: DesignSystemCatalog, expected: CanvasLibrary): void {
	if (!catalog.systems.some(({ library }) => library.id === expected.id && library.version === expected.version)) throw designSystemChanged();
}

export type DesignSystemTarget = { readonly kind: 'design' | 'slides'; } & (
	{ readonly draftId: string; } | { readonly sessionId: string; readonly threadId: string; }
);
export type DesignSystemChoice = readonly string[] | undefined;
export type PrepareDesignSystems = (sessionId: string, threadId: string, signal?: AbortSignal) => Promise<string | undefined>;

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

export const designSystemSelectionLimit = 4;

export function selectionUnavailable(): Error {
	return new Error(localize('sessions.design.selectionUnavailable', 'A selected design system is unavailable. Choose again before sending.'));
}

export function selectedSystems(catalog: DesignSystemCatalog, choice: DesignSystemChoice): readonly CanvasLibrary[] {
	const ids = choice ?? (catalog.defaultId ? [catalog.defaultId] : []);
	return ids.map(id => {
		const system = catalog.systems.find(item => item.library.id === id);
		if (!system) throw selectionUnavailable();
		return system.library;
	});
}
