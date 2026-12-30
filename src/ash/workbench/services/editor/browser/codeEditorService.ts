import { extUri } from '../../../../base/common/resources.js';
import { AbstractCodeEditorService } from '../../../../editor/browser/services/abstractCodeEditorService.js';
import type { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { Range } from '../../../../editor/common/core/range.js';
import { ScrollType } from '../../../../editor/common/editorCommon.js';
import { TextEditorSelectionSource } from '../../../../platform/editor/common/editor.js';
import { applyTextEditorOptions } from '../../../common/editor/editorOptions.js';
import { IEditorService } from '../common/editorService.js';

export class CodeEditorService extends AbstractCodeEditorService {
	constructor(@IEditorService private readonly editorService: IEditorService) {
		super();
		this._register(this.registerCodeEditorOpenHandler(async (input, source, sideBySide) => {
			if (source && input.options && !sideBySide && extUri.isEqual(input.resource, source.getModel()?.uri)) {
				const control = editorService.activeEditorPane?.getControl();
				if (this.listDiffEditors().some(diff => diff === control && diff.getModifiedEditor() === source)) {
					applyTextEditorOptions(input.options, source, ScrollType.Smooth);
					return source;
				}
			}
			const selection = input.options?.selection;
			const pane = await editorService.openEditor({ resource: input.resource }, {
				...input.options,
				selection: selection ? new Range(selection.startLineNumber, selection.startColumn, selection.endLineNumber ?? selection.startLineNumber, selection.endColumn ?? selection.startColumn) : undefined,
				selectionSource: TextEditorSelectionSource.NAVIGATION,
			}, sideBySide ? 'sideGroup' : 'activeGroup');
			return this.resolveCodeEditor(pane?.getControl());
		}));
	}

	public getActiveCodeEditor(): ICodeEditor | null {
		const control = this.editorService.activeEditorPane?.getControl();
		return this.resolveCodeEditor(control);
	}

	private resolveCodeEditor(control: unknown): ICodeEditor | null {
		const diff = this.listDiffEditors().find(editor => editor === control);
		const candidate = diff ? diff.getModifiedEditor() : control;
		return this.listCodeEditors().find(editor => editor === candidate) ?? null;
	}
}
