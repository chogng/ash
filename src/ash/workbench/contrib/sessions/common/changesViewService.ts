import type { IObservable } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export interface IChangesViewService {
	readonly reviewedFilesObs: IObservable<ReadonlySet<string>>;
	setChangesetFilesReviewState(resources: readonly URI[], reviewed: boolean): void;
}

export const IChangesViewService = createServiceIdentifier<IChangesViewService>('changesViewService');
