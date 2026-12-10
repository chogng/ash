import type { IObservable, IReader } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { ChangesViewMode } from './changes.js';

export interface IChangesDetailsViewState {
	readonly focus: readonly string[];
	readonly selection: readonly string[];
	readonly expanded: Readonly<Record<string, 0 | 1>>;
	readonly scrollTop: number;
}

/** Owns reconstructable Changes presentation state; Turn contents remain in ChatService. */
export interface IChangesViewService {
	readonly viewModeObs: IObservable<ChangesViewMode>;
	readonly reviewedFilesObs: IObservable<ReadonlySet<string>>;
	setViewMode(mode: ChangesViewMode): void;
	/** Restorable workspace filter preferences are keyed by Session and Thread. */
	getChangesetId(sessionResource: URI | undefined, reader?: IReader): string | undefined;
	setChangesetId(changesetId: string | undefined, sessionResource: URI): void;
	getRepositoryId(sessionResource: URI | undefined, reader?: IReader): string | undefined;
	setRepositoryId(repositoryId: string | undefined, sessionResource: URI): void;
	getDetailsViewState(sessionResource: URI, viewMode: ChangesViewMode): IChangesDetailsViewState | undefined;
	setDetailsViewState(sessionResource: URI, viewMode: ChangesViewMode, state: IChangesDetailsViewState): void;
	setChangesetFilesReviewState(resources: readonly URI[], reviewed: boolean): void;
}

export const IChangesViewService = createServiceIdentifier<IChangesViewService>('changesViewService');
