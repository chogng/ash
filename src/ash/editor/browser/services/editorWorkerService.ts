import { ITextModel } from '../../common/model.js';
import { Position } from '../../common/core/position.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { RunOnceScheduler } from '../../../base/common/async.js';
import { CompletionContext, type LanguageCompletionRequest, type CompletionProviderRegistrationOptions, type LanguageCompletionResult, type IInplaceReplaceSupportResult, type TextEdit } from '../../common/languages.js';
import type { IWebWorkerService } from '../../../platform/webWorker/browser/webWorkerService.js';
import { WebWorkerDescriptor } from '../../../platform/webWorker/browser/webWorkerDescriptor.js';
import { createServiceIdentifier } from '../../../platform/instantiation/common/instantiation.js';
import { Disposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { Range } from '../../common/core/range.js';
import { LanguageRequestCoordinator, LanguageRequestStatus } from '../../common/model/languageRequestCoordinator.js';
import { type TextModel } from '../../common/model/textModel.js';
import { type UnicodeHighlight } from '../../common/services/unicodeTextModelHighlighter.js';
import { WorkerTextModelSyncClient, modelChannel } from '../../common/services/textModelSync/textModelSync.impl.js';
import { editorWorkerWireCodec } from '../../common/services/editorWebWorker.js';
import { EDITOR_WORKER_TEXTUAL_SUGGEST_LANE, EDITOR_WORKER_MINIMAL_EDITS_LANE, EDITOR_WORKER_NAVIGATE_VALUE_LANE, EDITOR_WORKER_UNICODE_HIGHLIGHTS_LANE, type EditorWorkerImplementationFactory, type EditorWorkerLane, type EditorWorkerRequest, type EditorWorkerResult } from '../../common/services/editorWorker.js';

export type VersionedEditorWorkerFactory = (model: TextModel) => IVersionedEditorWorkerClient;

export const IVersionedEditorWorkerClient = createServiceIdentifier<IVersionedEditorWorkerClient>('versionedEditorWorkerClient');

export interface IVersionedEditorWorkerClient extends IDisposable {
	readonly _serviceBrand: undefined;
	textualSuggest(request: LanguageCompletionRequest, token?: CancellationToken): Promise<LanguageCompletionResult | undefined>;
	computeUnicodeHighlights(token?: CancellationToken): Promise<readonly UnicodeHighlight[] | undefined>;
	computeMoreMinimalEdits(edits: readonly TextEdit[], token?: CancellationToken): Promise<readonly TextEdit[] | undefined>;
	navigateValueSet(range: Range, up: boolean, wordDefinition: RegExp, token?: CancellationToken): Promise<IInplaceReplaceSupportResult | undefined>;
}

/** The host chooses the shared Worker policy; the client still owns one model lifetime. */
export function createEditorWorkerClient(model: TextModel, workers: IWebWorkerService): VersionedEditorWorkerClient {
	return new VersionedEditorWorkerClient(model, () => new WorkerTextModelSyncClient(workers.createWorkerClient(new WebWorkerDescriptor({
		label: 'ash-editor', channel: modelChannel,
		createWorker: () => new Worker(new URL('../../common/services/editorWebWorkerMain.ts', import.meta.url), { type: 'module', name: 'ash-editor' }),
	})), editorWorkerWireCodec));
}

/** Browser-side editor worker client with model-version gating and one reusable worker implementation. */
export class VersionedEditorWorkerClient extends Disposable implements IVersionedEditorWorkerClient {
	declare readonly _serviceBrand: undefined;
	private pending = 0;
	private readonly idle = this._register(new RunOnceScheduler(() => this.coordinator.restartWorker(), 5 * 60_000));
	private readonly coordinator: LanguageRequestCoordinator<EditorWorkerLane, EditorWorkerRequest, EditorWorkerResult>;

	constructor(model: TextModel, createWorker: EditorWorkerImplementationFactory) {
		super();
		this.coordinator = this._register(new LanguageRequestCoordinator(model, createWorker));
	}

	textualSuggest(request: LanguageCompletionRequest, token?: CancellationToken): Promise<LanguageCompletionResult | undefined> {
		return this.run(EDITOR_WORKER_TEXTUAL_SUGGEST_LANE, request, token) as Promise<LanguageCompletionResult | undefined>;
	}

	computeUnicodeHighlights(token?: CancellationToken): Promise<readonly UnicodeHighlight[] | undefined> {
		return this.run(EDITOR_WORKER_UNICODE_HIGHLIGHTS_LANE, Object.freeze({}), token) as Promise<readonly UnicodeHighlight[] | undefined>;
	}

	computeMoreMinimalEdits(edits: readonly TextEdit[], token?: CancellationToken): Promise<readonly TextEdit[] | undefined> {
		return this.run(EDITOR_WORKER_MINIMAL_EDITS_LANE, Object.freeze({ edits: Object.freeze([...edits]) }), token) as Promise<readonly TextEdit[] | undefined>;
	}

	navigateValueSet(range: Range, up: boolean, wordDefinition: RegExp, token?: CancellationToken): Promise<IInplaceReplaceSupportResult | undefined> {
		return this.run(EDITOR_WORKER_NAVIGATE_VALUE_LANE, Object.freeze({ range, up, wordDefinition }), token) as Promise<IInplaceReplaceSupportResult | undefined>;
	}

	private async run(lane: EditorWorkerLane, payload: EditorWorkerRequest, token?: CancellationToken): Promise<EditorWorkerResult> {
		this.idle.cancel();
		this.pending++;
		try {
			let value: EditorWorkerResult;
			const outcome = await this.coordinator.runLatest(lane, payload, result => {
				value = result.value;
			}, token ? { token } : {});
			return outcome.status === LanguageRequestStatus.Applied ? value : undefined;
		} finally {
			if (--this.pending === 0 && !this.isDisposed) this.idle.schedule();
		}
	}
}

export class WordBasedCompletionItemProvider implements CompletionProviderRegistrationOptions {
	readonly id = 'language.word';
	readonly languageIds = ['*'];

	constructor(private readonly worker: IVersionedEditorWorkerClient) { }

	provideCompletionItems(model: ITextModel, position: Position, context: CompletionContext, token: CancellationToken): Promise<LanguageCompletionResult | undefined> {
		return this.worker.textualSuggest({ languageId: model.getLanguageId(), resource: model.uri, position, context }, token);
	}
}
