import type { IObservable } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export type ChangesSelection =
	| { readonly scope: 'all'; readonly repositoryId?: string; }
	| { readonly scope: 'turn'; readonly turnId: string; readonly repositoryId?: string; }
	| { readonly scope: 'uncommitted'; readonly repositoryId: string; }
	| { readonly scope: 'branch'; readonly repositoryId: string; readonly baseRef: string; };

export interface IChangesRepository {
	readonly id: string;
	readonly label: string;
	readonly rootPath?: string;
	readonly failure?: string;
}

export interface IChangesPickerState {
	readonly scope: ChangesSelection['scope'];
	readonly label: string;
	readonly repositories: readonly IChangesRepository[];
	readonly repositoryId?: string;
	readonly summary?: { readonly files: number; readonly additions?: number; readonly deletions?: number; };
	readonly pending: boolean;
	readonly draft: boolean;
}

export interface IChangesViewService {
	readonly _serviceBrand: undefined;
	getSelection(resource: URI): ChangesSelection;
	setSelection(resource: URI, selection: ChangesSelection): void;
	getBaseBranch(resource: URI, repositoryId: string): string | undefined;
	readonly reviewedFilesObs: IObservable<ReadonlySet<string>>;
	setChangesetFilesReviewState(resources: readonly URI[], reviewed: boolean): void;
}

export const IChangesViewService = createServiceIdentifier<IChangesViewService>('changesViewService');
