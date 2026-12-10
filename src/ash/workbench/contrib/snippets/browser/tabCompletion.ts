import type { IKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import type { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { Range } from '../../../../editor/common/core/range.js';
import { Selection } from '../../../../editor/common/core/selection.js';
import { normalizeTextLineEndings } from '../../../../editor/common/core/textChange.js';
import { TextModel } from '../../../../editor/common/model/textModel.js';
import { SnippetController2 } from '../../../../editor/contrib/snippet/browser/snippetController2.js';
import { createSnippetVariables, parseSnippet } from '../../../../editor/contrib/snippet/common/snippetParser.js';
import { SuggestController } from '../../../../editor/contrib/suggest/browser/suggestController.js';
import { ISnippetsService } from './snippets.js';

/** Routes unhandled editor Tab presses to the window's current snippet definitions. */
export class TabCompletionController extends Disposable {
	private readonly editors = this._register(new DisposableMap<ICodeEditor>());

	constructor(
		@ICodeEditorService codeEditors: ICodeEditorService,
		@ISnippetsService private readonly snippets: ISnippetsService,
	) {
		super();
		this._register(codeEditors.onCodeEditorAdd(editor => this.trackEditor(editor)));
		this._register(codeEditors.onCodeEditorRemove(editor => this.editors.deleteAndDispose(editor)));
		for (const editor of codeEditors.listCodeEditors()) {
			this.trackEditor(editor);
		}
	}

	private trackEditor(editor: ICodeEditor): void {
		if (editor.isSimpleWidget) return;
		// The edit context publishes this after suggest handles its focused item
		// and before the view falls back to indentation.
		this.editors.set(editor, editor.onKeyDown(event => this.onKeyDown(editor, event)));
	}

	private onKeyDown(editor: ICodeEditor, event: IKeyboardEvent): void {
		if (event.key !== 'Tab' || event.browserEvent.defaultPrevented || event.isComposing
			|| event.shiftKey || event.ctrlKey || event.altKey || event.metaKey
			|| editor.getOption(EditorOption.tabCompletion) !== 'onlySnippets'
			|| editor.getOption(EditorOption.tabFocusMode) || editor.getOption(EditorOption.readOnly)
			|| !editor.hasTextFocus()) {
			return;
		}
		const model = editor.getModel();
		const selections = editor.getSelections();
		if (!(model instanceof TextModel) || selections?.length !== 1) return;
		const selection = selections[0]!;
		if (selection.startLineNumber !== selection.endLineNumber) return;
		const controller = SnippetController2.get(editor);
		if (!controller || controller.isInSnippet()) return;

		const position = selection.getPosition();
		const isCaret = selection.isEmpty();
		const line = isCaret ? model.getLineContent(position.lineNumber) : '';
		const selectedText = isCaret ? '' : model.getValueInRange(selection);
		const languageId = model.getLanguageIdAtPosition(position.lineNumber, position.column);
		const matches = this.snippets.getSnippetsSync(languageId).filter(({ prefix }) => {
			if (!prefix) return false;
			if (!isCaret) return selectedText === prefix;
			const end = position.column - 1;
			const start = end - prefix.length;
			return line.endsWith(prefix, end) && (start === 0 || !/[\p{L}\p{N}_]/u.test(line[start - 1]));
		});
		if (matches.length !== 1) {
			if (matches.length > 1 && isCaret) {
				const suggest = SuggestController.get(editor);
				if (suggest) {
					event.stop();
					suggest.triggerSuggest();
				}
			}
			return;
		}

		const match = matches[0]!;
		const range = isCaret
			? new Range(position.lineNumber, position.column - match.prefix.length, position.lineNumber, position.column)
			: selection;
		const fileVariables = createSnippetVariables(model.uri);
		const snippet = parseSnippet(normalizeTextLineEndings(match.body), {
			allowUnresolvedVariables: true,
			variables: { resolveVariable: name => name === 'TM_SELECTED_TEXT' ? selectedText : fileVariables.resolveVariable(name) },
		});
		const start = model.offsetAt(range.getStartPosition());
		editor.pushUndoStop();
		if (!editor.executeEdits('snippet.tabCompletion', [{ range, text: snippet.text }], inverseEdits => [
			Selection.fromPositions(inverseEdits[0]!.range.getEndPosition()),
		])) return;
		editor.pushUndoStop();
		controller.startSession(model, [start], snippet);
		event.stop();
	}
}
