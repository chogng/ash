import type { IEditorOptions } from '../../../editor/common/config/editorOptions.js';
import type { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import type { IDocumentDiffProviderOptions } from '../../../editor/common/diff/documentDiffProvider.js';
import { Range } from '../../../editor/common/core/range.js';
import type { IEditor, ScrollType } from '../../../editor/common/editorCommon.js';
import { TextEditorSelectionSource, type ITextEditorOptions } from '../../../platform/editor/common/editor.js';

/** Applies resource navigation to the editor that owns selection and scrolling. */
export function applyTextEditorOptions(options: ITextEditorOptions, editor: IEditor, scrollType: ScrollType): boolean {
	const selection = options.selection;
	if (!selection) {
		return false;
	}
	const range = new Range(
		selection.startLineNumber,
		selection.startColumn,
		selection.endLineNumber ?? selection.startLineNumber,
		selection.endColumn ?? selection.startColumn,
	);
	editor.setSelection(range, options.selectionSource ?? TextEditorSelectionSource.NAVIGATION);
	editor.revealRange(range, scrollType);
	return true;
}

/** Reads computation settings shared by single-file and multi-file diff panes. */
export function getDiffComputationOptions(configuration: IConfigurationService, languageId: string): IDocumentDiffProviderOptions {
	return {
		ignoreTrimWhitespace: configuration.getValue<boolean>('diffEditor.ignoreTrimWhitespace', { overrideIdentifier: languageId }),
		maxComputationTimeMs: configuration.getValue<number>('diffEditor.maxComputationTime', { overrideIdentifier: languageId }),
		computeMoves: configuration.getValue<boolean>('diffEditor.experimental.showMoves'),
	};
}

export function getDiffWordWrap(configuration: IConfigurationService, languageId?: string): NonNullable<IEditorOptions['wordWrap']> {
	const overrides = { overrideIdentifier: languageId };
	const value = configuration.getValue<'off' | 'on' | 'inherit'>('diffEditor.wordWrap', overrides);
	return value === 'inherit' ? configuration.getValue<NonNullable<IEditorOptions['wordWrap']>>('editor.wordWrap', overrides) : value;
}
