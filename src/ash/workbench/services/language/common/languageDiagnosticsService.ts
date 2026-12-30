import type { ITextModel } from '../../../../editor/common/model.js';
import { type LanguageDiagnosticSnapshot, type LanguageDiagnosticsHost, type LanguageLocationRequest } from '../../../../editor/common/languages.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { URI } from '../../../../base/common/uri.js';

/** Owns diagnostic aggregation across open models and unopened workspace resources. */
export interface ILanguageDiagnosticsService extends LanguageDiagnosticsHost {
	readonly _serviceBrand: undefined;
	getAllDiagnostics(): readonly LanguageDiagnosticSnapshot[];
	/** A document request must await retirement of the previous binding for this resource. */
	getPendingDocumentClose(resource: URI): Promise<void> | undefined;
	/** Background queries may yield to pending server diagnostics. Local publishers do not settle them. */
	isAwaitingServerDiagnostics(model: ITextModel, revision: number): boolean;
	/** True only for a revision acknowledged on the current document binding. */
	isDocumentSynchronized(request: LanguageLocationRequest): boolean;
}

export const ILanguageDiagnosticsService = createServiceIdentifier<ILanguageDiagnosticsService>('languageDiagnosticsService');

export { type LanguageDiagnosticSnapshot, type LanguageDiagnosticsPublisher } from '../../../../editor/common/languages.js';
