import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import type { Position } from '../../../../common/core/position.js';
import type { ITextModel } from '../../../../common/model.js';
import { onUnexpectedExternalError } from '../../../../../base/common/errors.js';
import { toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { StringEdit } from '../../../../common/core/edits/stringEdit.js';
import { OffsetRange } from '../../../../common/core/ranges/offsetRange.js';
import { EditDeltaInfo } from '../../../../common/textModelEditSource.js';
import {
	InlineCompletionEndOfLifeReasonKind as End, PartialAcceptTriggerKind, type InlineCompletionEndOfLifeReason,
	type InlineCompletions, type InlineCompletionsDisposeReason, type InlineCompletion,
	type InlineCompletionsProvider, type InlineCompletionContext, InlineCompletionTriggerKind, type LifetimeSummary,
} from '../../../../common/languages.js';
import type { InlineSuggestion } from './inlineCompletionsModel.js';
import type { TypingIntervalResult } from './typingSpeed.js';
import { computeEditKind } from './editKind.js';

interface RequestInfo {
	readonly model: ITextModel;
	readonly position: Position;
	readonly languageId: string;
	readonly context: InlineCompletionContext;
}

function notifyProvider(callback: () => unknown): void {
	try {
		const result = callback();
		if (result) void Promise.resolve(result).catch(onUnexpectedExternalError);
	} catch (error) {
		onUnexpectedExternalError(error);
	}
}

export class InlineSuggestionLifetime {
	private started: number | undefined;
	private ended = false;
	private readonly summary: LifetimeSummary;
	private reason: InlineCompletionEndOfLifeReason = { kind: End.Ignored, userTypingDisagreed: false };

	constructor(
		readonly provider: InlineCompletionsProvider,
		private readonly result: InlineCompletions,
		readonly original: InlineCompletion,
		private readonly request: RequestInfo,
		private readonly start: number,
		providerStart: number,
		availableProviders: string,
		typing: TypingIntervalResult,
	) {
		this.summary = {
			requestUuid: request.context.requestUuid, correlationId: original?.correlationId, languageId: request.languageId,
			partiallyAccepted: 0, partiallyAcceptedCountSinceOriginal: 0, partiallyAcceptedCharactersSinceOriginal: 0,
			partiallyAcceptedRatioSinceOriginal: 0, shown: false, shownDuration: 0, shownDurationUncollapsed: 0,
			timeUntilShown: undefined, timeUntilActuallyShown: undefined, timeUntilProviderRequest: providerStart - start,
			timeUntilProviderResponse: Date.now() - start, notShownReason: undefined, editorType: 'codeEditor',
			viewKind: undefined,
			preceeded: false, // Preserve the telemetry key. codespell:ignore preceeded
			requestReason: request.context.triggerKind === InlineCompletionTriggerKind.Explicit ? 'explicit' : 'automatic', availableProviders,
			typingInterval: typing.averageInterval, typingIntervalCharacterCount: typing.characterCount, selectedSuggestionInfo: !!request.context.selectedSuggestionInfo,
			skuPlan: undefined, skuType: undefined, renameCreated: undefined, renameDuration: undefined,
			renameTimedOut: undefined, renameDroppedOtherEdits: undefined, renameDroppedRenameEdits: undefined,
			editKind: undefined,
		};
	}

	get commands() { return this.result.commands ?? []; }
	get suppressSuggestions(): boolean | undefined { return this.result.suppressSuggestions; }
	get forwardStable(): boolean { return !!this.result.enableForwardStability; }
	get keepOnSelectionChange(): boolean { return !!this.result.keepOnSelectionChange; }
	get shown(): boolean { return this.summary.shown; }

	disagree(): void {
		if (this.reason.kind === End.Ignored) this.reason.userTypingDisagreed = true;
	}

	show(suggestion: InlineSuggestion, viewKind: string): void {
		if (this.ended) return;
		this.pause();
		this.started = Date.now();
		const summary = this.summary;
		summary.viewKind = viewKind;
		if (summary.shown) return;
		summary.shown = true;
		summary.timeUntilShown = summary.timeUntilActuallyShown = this.started - this.start;
		const edit = suggestion.kind === 'inlineEdit' ? suggestion.change : suggestion.edit;
		const model = this.request.model;
		const foreign = suggestion.kind === 'inlineEdit' && suggestion.otherDocument;
		summary.isForAnotherDocument = !!foreign;
		if (!foreign && !model.isDisposed()) {
			const offsets = new OffsetRange(model.getOffsetAt(edit.range.getStartPosition()), model.getOffsetAt(edit.range.getEndPosition()));
			summary.editKind = computeEditKind(StringEdit.replace(offsets, edit.text), model, this.request.position)?.toString();
		}
		summary.lineCountModified = edit.text.split('\n').length;
		summary.lineCountOriginal = edit.range.endLineNumber - edit.range.startLineNumber + 1;
		summary.characterCountModified = edit.text.length;
		summary.characterCountOriginal = foreign || model.isDisposed() ? 0 : model.getValueLengthInRange(edit.range);
		const delta = new EditDeltaInfo(summary.lineCountModified, summary.lineCountOriginal, summary.characterCountModified, summary.characterCountOriginal);
		notifyProvider(() => this.provider.handleItemDidShow?.(this.result, this.original, suggestion.item.insertText, delta));
	}

	pause(): void {
		if (this.started === undefined) return;
		const elapsed = Date.now() - this.started;
		this.started = undefined;
		this.summary.shownDuration += elapsed;
		if (this.summary.viewKind !== 'collapsed') this.summary.shownDurationUncollapsed += elapsed;
	}

	partial(kind: 'word' | 'line', characters: number, remaining: number, acceptedLength: number): void {
		if (this.ended) return;
		const summary = this.summary;
		summary.partiallyAccepted++;
		summary.partiallyAcceptedCountSinceOriginal++;
		summary.partiallyAcceptedCharactersSinceOriginal += characters;
		summary.partiallyAcceptedRatioSinceOriginal += (1 - summary.partiallyAcceptedRatioSinceOriginal) * characters / Math.max(1, remaining);
		const info = { kind: kind === 'word' ? PartialAcceptTriggerKind.Word : PartialAcceptTriggerKind.Line, acceptedLength };
		notifyProvider(() => this.provider.handlePartialAccept?.(this.result, this.original, acceptedLength, info));
	}

	accept(alternativeAction = false): void {
		this.reason = { kind: End.Accepted, alternativeAction };
		if (alternativeAction) this.summary.renameCreated = true;
	}

	reject(): void {
		if (this.summary.shown) this.reason = { kind: End.Rejected };
	}

	end(disposeReason: InlineCompletionsDisposeReason): void {
		if (this.ended) return;
		this.ended = true;
		this.pause();
		if (!this.summary.shown) this.summary.notShownReason = disposeReason.kind;
		if (this.reason.kind === End.Rejected) notifyProvider(() => this.provider.handleRejection?.(this.result, this.original));
		notifyProvider(() => this.provider.handleEndOfLifetime?.(this.result, this.original, this.reason, this.summary));
	}
}

/** A result belongs to its request until released or handed over to another editor. */
export class InlineCompletionsSource {
	readonly requestUuid = 'icr-' + generateUuid();
	readonly start = Date.now();
	private readonly cancellation = new CancellationTokenSource();
	readonly token = this.cancellation.token;
	private readonly lists = new Map<InlineSuggestionLifetime[], (reason: InlineCompletionsDisposeReason) => void>();
	private closed = false;
	private settled = false;
	private references = 0;

	constructor(private readonly typing: TypingIntervalResult) { }

	// Applying edits can synchronously hide the preview while a provider command is still running.
	retain(): IDisposable {
		this.references++;
		return toDisposable(() => {
			if (--this.references === 0 && this.closed) this.releaseAll();
		});
	}

	add(provider: InlineCompletionsProvider, result: InlineCompletions, request: RequestInfo, providerStart: number, providers: string, cancelled?: InlineCompletionsDisposeReason): InlineSuggestionLifetime[] {
		const list = result.items.map(item => new InlineSuggestionLifetime(provider, result, item, request, this.start, providerStart, providers, this.typing));
		this.lists.set(list, reason => notifyProvider(() => provider.disposeInlineCompletions?.(result, reason)));
		if (cancelled || this.closed) this.release(list, cancelled ?? { kind: 'tokenCancellation' });
		else if (!list.length) this.release(list, { kind: 'empty' });
		return list;
	}

	release(list: InlineSuggestionLifetime[], reason: InlineCompletionsDisposeReason): void {
		const dispose = this.lists.get(list);
		if (!dispose) return;
		this.lists.delete(list);
		for (const item of list) item.end(reason);
		dispose(reason);
	}

	finish(): void {
		this.settled = true;
	}

	dispose(): void {
		if (this.closed) return;
		this.closed = true;
		this.cancellation.dispose(true);
		if (!this.references) this.releaseAll();
	}

	private releaseAll(): void {
		const pending = !this.settled;
		for (const list of this.lists.keys()) this.release(list, { kind: pending ? 'tokenCancellation' : 'other' });
	}
}
