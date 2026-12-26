import { CancellationError } from '../../../base/common/errors.js';
import { AppServerRemoteError } from '../../agentHost/common/appServerError.js';
import { APP_SERVER_METHODS, type AppServerMethod, type LanguageOperationParams, type MethodParams, type MethodResult } from '../../../../../.build/protocol/typescript/index.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest, voidResult } from '../../agentHost/browser/appServerRequest.js';
import type { UnavailableOperation } from '../../agentHost/browser/disconnectedAppServer.js';
import { runCancellableLanguageRequest, type ILanguageApi, type LanguageRequestOptions } from '../common/languageApi.js';

export function createDisconnectedLanguageApi(unavailable: UnavailableOperation): ILanguageApi {
	return { save: () => unavailable('language.save'), servers: () => unavailable('language.servers'), synchronize: () => unavailable('language.synchronize'), synchronizeEdits: () => unavailable('language.synchronizeEdits'), close: () => unavailable('language.close'), hover: () => unavailable('language.hover'), completions: () => unavailable('language.completions'), resolveCompletion: () => unavailable('language.resolveCompletion'), executeCommand: () => unavailable('language.executeCommand'), documentDiagnostics: () => unavailable('language.documentDiagnostics'), directoryDiagnostics: () => unavailable('language.directoryDiagnostics'), formatDocument: () => unavailable('language.formatDocument'), formatRange: () => unavailable('language.formatRange'), formatOnType: () => unavailable('language.formatOnType'), signatureHelp: () => unavailable('language.signatureHelp'), inlayHints: () => unavailable('language.inlayHints'), linkedEditingRanges: () => unavailable('language.linkedEditingRanges'), semanticTokens: () => unavailable('language.semanticTokens'), documentSymbols: () => unavailable('language.documentSymbols'), codeLenses: () => unavailable('language.codeLenses'), resolveCodeLens: () => unavailable('language.resolveCodeLens'), documentLinks: () => unavailable('language.documentLinks'), resolveDocumentLink: () => unavailable('language.resolveDocumentLink'), documentColors: () => unavailable('language.documentColors'), colorPresentations: () => unavailable('language.colorPresentations'), foldingRanges: () => unavailable('language.foldingRanges'), locations: () => unavailable('language.locations'), hierarchy: () => unavailable('language.hierarchy'), directorySymbols: () => unavailable('language.directorySymbols'), prepareRename: () => unavailable('language.prepareRename'), rename: () => unavailable('language.rename'), codeActions: () => unavailable('language.codeActions'), resolveCodeAction: () => unavailable('language.resolveCodeAction') };
}

export function createAppServerLanguageApi(connection: AppServerProtocolClient): ILanguageApi {
	return {
		servers: params => appServerRequest(connection, 'language/servers', params),
		synchronize: params => voidResult(languageServerRequest(connection, 'language/synchronize', params)),
		synchronizeEdits: params => languageServerRequest(connection, 'language/synchronizeEdits', params),
		save: params => voidResult(appServerRequest(connection, 'language/save', params)),
		close: params => voidResult(appServerRequest(connection, 'language/close', params)),
		hover: (params, options) => languageRequest(connection, 'language/hover', params, options, languageOperationParams),
		completions: (params, options) => languageRequest(connection, 'language/completions', params, options, languageOperationParams),
		resolveCompletion: (params, options) => languageRequest(connection, 'language/resolveCompletion', params, options, languageOperationParams),
		executeCommand: params => voidResult(appServerRequest(connection, 'language/executeCommand', params)),
		documentDiagnostics: (params, options) => languageRequest(connection, 'language/documentDiagnostics', params, options, languageOperationParams),
		directoryDiagnostics: (params, options) => languageRequest(connection, 'language/directoryDiagnostics', params, options, languageOperationParams),
		formatDocument: (params, options) => languageRequest(connection, 'language/formatDocument', params, options, languageOperationParams),
		formatOnType: (params, options) => languageRequest(connection, 'language/formatOnType', params, options, languageOperationParams),
		formatRange: (params, options) => languageRequest(connection, 'language/formatRange', params, options, languageOperationParams),
		signatureHelp: (params, options) => languageRequest(connection, 'language/signatureHelp', params, options, languageOperationParams),
		inlayHints: (params, options) => languageRequest(connection, 'language/inlayHints', params, options, languageOperationParams),
		linkedEditingRanges: (params, options) => languageRequest(connection, 'language/linkedEditingRanges', params, options, languageOperationParams),
		semanticTokens: (params, options) => languageRequest(connection, 'language/semanticTokens', params, options, languageOperationParams),
		documentSymbols: (params, options) => languageRequest(connection, 'language/documentSymbols', params, options, languageOperationParams),
		codeLenses: (params, options) => languageRequest(connection, 'language/codeLenses', params, options, languageOperationParams),
		resolveCodeLens: (params, options) => languageRequest(connection, 'language/resolveCodeLens', params, options, languageOperationParams),
		documentLinks: (params, options) => languageRequest(connection, 'language/documentLinks', params, options, languageOperationParams),
		resolveDocumentLink: (params, options) => languageRequest(connection, 'language/resolveDocumentLink', params, options, languageOperationParams),
		documentColors: (params, options) => languageRequest(connection, 'language/documentColors', params, options, languageOperationParams),
		colorPresentations: (params, options) => languageRequest(connection, 'language/colorPresentations', params, options, languageOperationParams),
		foldingRanges: (params, options) => languageRequest(connection, 'language/foldingRanges', params, options, languageOperationParams),
		locations: (params, options) => languageRequest(connection, 'language/locations', params, options, languageOperationParams),
		hierarchy: (params, options) => languageRequest(connection, 'language/hierarchy', params, options, languageOperationParams),
		directorySymbols: (params, options) => languageRequest(connection, 'language/directorySymbols', params, options, languageOperationParams),
		prepareRename: (params, options) => languageRequest(connection, 'language/prepareRename', params, options, languageOperationParams),
		rename: (params, options) => languageRequest(connection, 'language/rename', params, options, languageOperationParams),
		codeActions: (params, options) => languageRequest(connection, 'language/codeActions', params, options, languageOperationParams),
		resolveCodeAction: (params, options) => languageRequest(connection, 'language/resolveCodeAction', params, options, languageOperationParams),
	};
}

function languageRequest<M extends AppServerMethod, P extends { readonly dirId?: string; readonly document?: { readonly dirId?: string; }; }>(
	connection: AppServerProtocolClient,
	method: M,
	request: P,
	options: LanguageRequestOptions | undefined,
	wrap: (operationId: string, request: P, syntaxDocumentId?: string) => MethodParams<M>,
): Promise<MethodResult<M>> {
	const dirId = request.document?.dirId ?? request.dirId;
	return runCancellableLanguageRequest(
		options,
		operationId => {
			const id = request.document && !dirId?.startsWith('session:') ? options?.getSyntaxDocumentId?.() : undefined;
			const wire = id ? { ...request, document: { ...request.document, text: '' } } : request;
			const pending = languageServerRequest(connection, method, wrap(operationId, wire, id));
			// A subsequent edit can win the race after the local revision check.
			// Never replay the superseded document as an inline request.
			return id ? pending.catch(error => {
				if (error instanceof AppServerRemoteError && error.errorName === 'RequestCancelled') throw new CancellationError();
				throw error;
			}) : pending;
		},
		operationId => appServerRequest(connection, 'language/cancel', { operationId, ...(dirId?.startsWith('session:') ? { dirId } : {}) }),
	);
}

function languageServerRequest<M extends AppServerMethod>(connection: AppServerProtocolClient, method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
	// A cold language request may acquire the pinned server before initialization. The backend
	// bounds download and startup separately; preserve cancellation while allowing that first use.
	return connection.request(APP_SERVER_METHODS[method], params, { timeoutMs: 120_000 });
}

function languageOperationParams<P>(operationId: string, request: P, syntaxDocumentId?: string): LanguageOperationParams<P> {
	return { operationId, request, ...(syntaxDocumentId ? { syntaxDocumentId } : {}) };
}
