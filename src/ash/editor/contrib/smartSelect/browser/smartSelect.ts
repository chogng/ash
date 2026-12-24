import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { registerEditorContribution } from '../../../browser/editorFeatureRegistration.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { Selection } from '../../../common/core/selection.js';
import { Range } from '../../../common/core/range.js';
import { type View } from '../../../browser/view.js';
import { expandSmartSelection, expandSmartSelectionToWord } from '../common/smartSelectionExpansion.js';
import { createLanguageFeatureRequest, isLanguageFeatureRequestCurrent } from '../../../common/languages.js';
import { ILanguageFeaturesService } from '../../../common/services/languageFeatures.js';
import { type ICodeEditor } from '../../../browser/editorBrowser.js';

/** Routes the editor smart-select shortcut into the DOM-free range expansion policy. */
export class SmartSelectController extends Disposable {
	private readonly history: Array<readonly Selection[]> = [];
	private request: CancellationTokenSource | undefined;

	constructor(
		private readonly input: HTMLElement,
		private readonly editor: ICodeEditor,
		private readonly viewport: View,
		private readonly onError: (error: unknown) => void,
		@ILanguageFeaturesService private readonly languageFeatures: ILanguageFeaturesService,
	) {
		super();
		if (viewport.textModel !== editor.getModel()) throw new TypeError('Stanza smart select dependencies must share a text model');
		this._register(addDisposableListener(input, 'keydown', event => this.handleKeydown(event), true));
		this._register(editor.onDidChangeCursorSelection(event => {
			if (event.source !== 'editor.action.smartSelect.expand' && event.source !== 'editor.action.smartSelect.shrink') {
				this.reset();
			}
		}));
		this._register(toDisposable(() => this.reset()));
		this._register(viewport.textModel.onDidChangeContent(() => this.reset()));
		this._register(viewport.textModel.onDidChangeLanguage(() => this.reset()));
		this._register(viewport.textModel.onWillDispose(() => this.reset()));
		this._register(languageFeatures.selectionRangeProvider.onDidChange(() => this.reset()));
		this._register(editor.onDidBlurEditorWidget(() => this.reset()));
	}

	private reset(): void {
		this.request?.dispose(true);
		this.request = undefined;
		this.history.length = 0;
	}

	private handleKeydown(event: KeyboardEvent): void {
		if (event.defaultPrevented || event.isComposing || event.altKey || (!event.ctrlKey && !event.metaKey) || !event.shiftKey) return;
		if (event.key === 'ArrowRight') {
			stopEvent(event, { immediate: true });
			const before = this.editor.getSelections()!;
			this.request?.dispose(true);
			this.request = undefined;
			const { selectSubwords } = this.editor.getOption(EditorOption.smartSelect);
			const wordSelections = before.map(selection => expandSmartSelectionToWord(this.viewport.textModel, selection, selectSubwords));
			if (wordSelections.every(selection => selection !== undefined)) {
				this.commitExpansion(before, wordSelections);
				return;
			}
			const request = this.request = new CancellationTokenSource();
			void this.expand(request, before);
		} else if (event.key === 'ArrowLeft') {
			stopEvent(event, { immediate: true });
			this.request?.dispose(true);
			this.request = undefined;
			const previous = this.history.pop();
			if (previous) this.editor.setSelections(previous, 'editor.action.smartSelect.shrink');
			this.viewport.revealPosition(this.editor.getSelections()![0]!.getPosition());
		}
	}

	private async expand(request: CancellationTokenSource, before: Selection[]): Promise<void> {
		const model = this.viewport.textModel;
		const context = Object.freeze({
			...createLanguageFeatureRequest(model, model.getLanguageId(), request.token),
			resource: model.uri,
			ranges: Object.freeze([...before]),
		});
		const syntaxRanges = before.map(() => [] as Range[]);
		try {
			for (const provider of this.languageFeatures.selectionRangeProvider.ordered(model)) {
				if (!isLanguageFeatureRequestCurrent(context)) {
					return;
				}
				try {
					const groups = await provider.provideSelectionRanges(context.model, context.ranges.map(range => range.getStartPosition()), request.token);
					if (!groups || groups.length !== before.length) continue;
					groups.forEach((group, index) => syntaxRanges[index]!.push(...group.map(item => Range.lift(item.range))));
				} catch (error) {
					if (!request.token.isCancellationRequested && !isCancellationError(error)) {
						this.onError(error);
					}
				}
			}
			if (isLanguageFeatureRequestCurrent(context) && this.request === request) {
				const { selectSubwords } = this.editor.getOption(EditorOption.smartSelect);
				const after = before.map((selection, index) => expandSmartSelection(model, selection, syntaxRanges[index]!, selectSubwords));
				this.commitExpansion(before, after);
			}
		} finally {
			if (this.request === request) {
				this.request = undefined;
			}
		}
	}

	private commitExpansion(before: Selection[], after: Selection[]): void {
		if (!Selection.selectionsArrEqual(this.editor.getSelections()!, before) || Selection.selectionsArrEqual(before, after)) {
			return;
		}
		this.history.push(before);
		this.editor.setSelections(after, 'editor.action.smartSelect.expand');
		this.viewport.revealPosition(this.editor.getSelections()![0]!.getPosition());
	}
}

registerEditorContribution({
	id: 'editor.contrib.smartSelect',
	install: context => {
		if (context.kind !== 'text') return;
		return context.instantiationService.createInstance(SmartSelectController,
			context.controller.element,
			context.editor,
			context.view,
			context.onLanguageError,
		);
	},
});
