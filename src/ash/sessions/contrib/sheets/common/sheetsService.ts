import type { WorkbookContent } from './worksheet.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { WorkbookKind, WorkbookModel } from './workbookModel.js';

export const ISheetsService = createServiceIdentifier<ISheetsService>('sheetsService');

export interface ISheetsService {
	readonly drafts: IObservable<ReadonlyMap<string, WorkbookModel>>;
	readonly isRestoring: IObservable<boolean>;
	readonly ready: Promise<void>;
	create(kind: WorkbookKind, content?: WorkbookContent, title?: string): Promise<WorkbookModel>;
	save(draft: WorkbookModel): Promise<void>;
	resource(draft: WorkbookModel): URI;
	rename(draft: WorkbookModel, title: string): Promise<void>;
	delete(draft: WorkbookModel): Promise<void>;
}
