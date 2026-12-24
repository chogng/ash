import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IBulkEditService } from '../../../../browser/services/bulkEditService.js';
import type { ICodeEditor } from '../../../../browser/editorBrowser.js';
import { IRenameSymbolTrackerService } from '../../../../browser/services/renameSymbolTrackerService.js';
import { Range } from '../../../../common/core/range.js';
import { createLanguageFeatureRequest, isLanguageFeatureRequestCurrent } from '../../../../common/languages.js';
import type { TextModel } from '../../../../common/model/textModel.js';
import { ILanguageFeaturesService } from '../../../../common/services/languageFeatures.js';
import { prepareRenameAtPosition, renameEditOptions } from '../../../rename/browser/rename.js';
import type { InlineSuggestion } from './inlineCompletionsModel.js';

/** Offer semantic rename only for a provider-designated complete identifier replacement. */
export function canRename(editor: ICodeEditor, model: TextModel, suggestion: InlineSuggestion): boolean {
	if (suggestion.kind !== 'inlineEdit' || suggestion.otherDocument || !suggestion.item.supportsRename) return false;
	const { range, text } = suggestion.edit;
	const word = model.getWordAtPosition(range.getStartPosition());
	return !!word && word.startColumn === range.startColumn && word.endColumn === range.endColumn
		&& range.startLineNumber === range.endLineNumber && /^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u.test(text)
		&& editor.invokeWithinContext(accessor => accessor.get(ILanguageFeaturesService).renameProvider.has(model));
}

export async function renameSymbol(editor: ICodeEditor, model: TextModel, suggestion: InlineSuggestion, token: CancellationToken, onError: (error: unknown) => void): Promise<boolean> {
	const { registry, bulk, tracked } = editor.invokeWithinContext(accessor => ({
		registry: accessor.get(ILanguageFeaturesService).renameProvider,
		bulk: accessor.get(IBulkEditService),
		tracked: accessor.getOptional(IRenameSymbolTrackerService)?.trackedWord.get(),
	}));
	const { range, text: newName } = suggestion.edit;
	const original = model.getValueInRange(range);
	const context = {
		...createLanguageFeatureRequest(model, model.getLanguageId(), token),
		resource: model.uri, position: range.getStartPosition(),
	};
	const target = await prepareRenameAtPosition(registry, context, onError);
	if (!target || !target.preparation.range.equalsRange(range) || !isLanguageFeatureRequestCurrent(context)) return false;
	const result = await target.provider.provideRenameEdits(context.model, context.position, newName, token);
	if (!isLanguageFeatureRequestCurrent(context) || editor.getModel() !== model) return false;
	if (!result) return false;
	// Do not rewrite the occurrence the user has already renamed.
	const alreadyRenamed = tracked?.model === model && tracked.originalWord === original && tracked.currentWord === newName
		&& model.getValueInRange(tracked.currentRange) === newName ? tracked.currentRange : undefined;
	const edits = result.edits.filter(entry => !alreadyRenamed || !('textEdit' in entry) || entry.resource.toString() !== model.uri.toString() || !Range.equalsRange(entry.textEdit.range, alreadyRenamed));
	return (await bulk.apply({ edits }, { ...renameEditOptions(newName), editor, token })).isApplied;
}
