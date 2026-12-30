import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IResourceEditorInput } from '../../../common/editor.js';

export const enum GoFilter {
	NONE,
	EDITS,
	NAVIGATION,
}

/** Navigates through editors and locations visited in the current Workbench. */
export interface IHistoryService {
	readonly _serviceBrand: undefined;
	getHistory(): readonly IResourceEditorInput[];
	/** Forgets an explicitly removed resource in the open and closed editor history. */
	remove(resource: URI): void;
	goBack(filter?: GoFilter): Promise<void>;
	goForward(filter?: GoFilter): Promise<void>;
	/** Reopens the most recently closed available editor as a pinned tab. */
	reopenLastClosedEditor(): Promise<void>;
}

export const IHistoryService = createServiceIdentifier<IHistoryService>('historyService');
