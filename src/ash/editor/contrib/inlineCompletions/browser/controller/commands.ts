import { EditorAction, registerEditorAction, type ServicesAccessor } from '../../../../browser/editorFeatureRegistration.js';
import type { ICodeEditor } from '../../../../browser/editorBrowser.js';
import type { InlineCompletionsProvider } from '../../../../common/languages.js';
import { EditorContextKeys } from '../../../../common/editorContextKeys.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { localize2 } from '../../../../../nls.js';
import { InlineCompletionsController } from './inlineCompletionsController.js';
import { InlineCompletionContextKeys } from './inlineCompletionContextKeys.js';
import { inlineSuggestCommitAlternativeActionId, renameSymbolCommandId, hideInlineCompletionId, inlineSuggestCommitId, jumpToNextInlineEditId, showNextInlineSuggestionActionId, showPreviousInlineSuggestionActionId, toggleShowCollapsedId } from './commandIds.js';

const ghostVisible = InlineCompletionContextKeys.inlineSuggestionVisible.isEqualTo(true);
const editVisible = InlineCompletionContextKeys.inlineEditVisible.isEqualTo(true);
const suggestionVisible = ContextKeyExpr.or(ghostVisible, editVisible);
const editorFocused = EditorContextKeys.editorTextFocus.isEqualTo(true);

export const providerIdSchemaUri = 'vscode://schemas/inlineCompletionProviderIdArgs';

export function inlineCompletionProviderGetMatcher(provider: InlineCompletionsProvider): string[] {
	const id = provider.providerId;
	if (!id) return [];
	return id.extensionId ? [id.toStringWithoutVersion(), id.extensionId + ':*'] : [id.toStringWithoutVersion()];
}

export class TriggerInlineSuggestionAction extends EditorAction {
	constructor() {
		super({
			id: 'editor.action.inlineSuggest.trigger',
			label: localize2('inlineSuggest.trigger', 'Trigger Inline Suggestion'),
			metadata: {
				description: localize2('inlineSuggest.trigger', 'Trigger Inline Suggestion'),
				args: [{
					name: 'args', isOptional: true,
					schema: { type: 'object', properties: { providerId: { $ref: providerIdSchemaUri }, explicit: { type: 'boolean' }, changeHintData: {} } },
				}],
			},
			precondition: EditorContextKeys.writable,
			kbOpts: {
				primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.Space,
				mac: { primary: KeyMod.WinCtrl | KeyMod.Alt | KeyCode.Space },
				weight: KeybindingWeight.EditorContrib,
				kbExpr: EditorContextKeys.editorTextFocus.isEqualTo(true),
			},
		});
	}

	public async run(_accessor: ServicesAccessor, editor: ICodeEditor, args?: unknown): Promise<void> {
		editor.focus();
		const options = args && typeof args === 'object' ? args : {};
		const providerId = 'providerId' in options && typeof options.providerId === 'string' ? options.providerId : undefined;
		const explicit = !('explicit' in options && options.explicit === false);
		await InlineCompletionsController.get(editor)?.trigger(explicit ? 'explicit' : 'automatic',
			providerId ? provider => inlineCompletionProviderGetMatcher(provider).includes(providerId) : undefined,
			false, 'changeHintData' in options ? { data: options.changeHintData } : undefined);
	}
}

export class AcceptInlineCompletion extends EditorAction {
	constructor() {
		super({
			id: inlineSuggestCommitId,
			label: localize2('inlineSuggest.commit', 'Accept Inline Suggestion'),
			precondition: ContextKeyExpr.and(EditorContextKeys.writable, suggestionVisible),
			kbOpts: {
				primary: KeyCode.Tab,
				secondary: [KeyMod.Alt | KeyCode.Enter],
				weight: KeybindingWeight.EditorContrib + 1,
				kbExpr: ContextKeyExpr.and(editorFocused, ContextKeyExpr.not('editorTabMovesFocus'), ContextKeyExpr.not('suggestWidgetVisible'), ContextKeyExpr.not('inSnippetMode'),
					ContextKeyExpr.or(ghostVisible, InlineCompletionContextKeys.tabShouldAcceptInlineEdit.isEqualTo(true))),
			},
		});
	}

	public run(_accessor: ServicesAccessor, editor: ICodeEditor): void {
		InlineCompletionsController.get(editor)?.accept();
	}
}

export class HideInlineCompletion extends EditorAction {
	constructor() {
		super({
			id: hideInlineCompletionId,
			label: localize2('inlineSuggest.hide', 'Hide Inline Suggestion'),
			precondition: suggestionVisible,
			kbOpts: {
				primary: KeyCode.Escape,
				weight: KeybindingWeight.EditorContrib,
				kbExpr: EditorContextKeys.editorTextFocus.isEqualTo(true),
			},
		});
	}

	public run(_accessor: ServicesAccessor, editor: ICodeEditor): void {
		InlineCompletionsController.get(editor)?.reject();
	}
}

export class JumpToNextInlineEdit extends EditorAction {
	constructor() {
		super({
			id: jumpToNextInlineEditId,
			label: localize2('inlineEdit.jumpToNext', 'Jump to Next Inline Edit'),
			precondition: editVisible,
			kbOpts: {
				primary: KeyCode.Tab, weight: KeybindingWeight.EditorContrib + 2,
				kbExpr: ContextKeyExpr.and(editorFocused, InlineCompletionContextKeys.tabShouldJumpToInlineEdit.isEqualTo(true),
					ContextKeyExpr.not('editorTabMovesFocus'), ContextKeyExpr.not('suggestWidgetVisible'), ContextKeyExpr.not('inSnippetMode')),
			},
		});
	}
	run(_accessor: ServicesAccessor, editor: ICodeEditor): void { InlineCompletionsController.get(editor)?.jump(); }
}

export class AcceptNextWordOfInlineCompletion extends EditorAction {
	constructor() {
		super({
			id: 'editor.action.inlineSuggest.acceptNextWord',
			label: localize2('inlineSuggest.acceptNextWord', 'Accept Next Word of Inline Suggestion'),
			precondition: ghostVisible,
			kbOpts: {
				primary: KeyMod.CtrlCmd | KeyCode.RightArrow, weight: KeybindingWeight.EditorContrib + 1,
				kbExpr: ContextKeyExpr.and(editorFocused, InlineCompletionContextKeys.cursorBeforeGhostText.isEqualTo(true)),
			},
		});
	}
	run(_accessor: ServicesAccessor, editor: ICodeEditor): void { InlineCompletionsController.get(editor)?.acceptNext('word'); }
}

export class AcceptNextLineOfInlineCompletion extends EditorAction {
	constructor() {
		super({ id: 'editor.action.inlineSuggest.acceptNextLine', label: localize2('inlineSuggest.acceptNextLine', 'Accept Next Line of Inline Suggestion'), precondition: ghostVisible });
	}
	run(_accessor: ServicesAccessor, editor: ICodeEditor): void { InlineCompletionsController.get(editor)?.acceptNext('line'); }
}

export class ToggleInlineCompletionShowCollapsed extends EditorAction {
	constructor() {
		super({ id: toggleShowCollapsedId, label: localize2('inlineEdit.toggleCollapsed', 'Toggle Collapsed Inline Edit'), precondition: editVisible });
	}
	run(_accessor: ServicesAccessor, editor: ICodeEditor): void { InlineCompletionsController.get(editor)?.toggleShowCollapsed(); }
}

export class ShowNextInlineSuggestionAction extends EditorAction {
	constructor() {
		super({
			id: showNextInlineSuggestionActionId, label: localize2('inlineSuggest.next', 'Show Next Inline Suggestion'), precondition: suggestionVisible,
			kbOpts: { primary: KeyMod.Alt | KeyCode.BracketRight, weight: KeybindingWeight.EditorContrib, kbExpr: editorFocused },
		});
	}
	run(_accessor: ServicesAccessor, editor: ICodeEditor): void { InlineCompletionsController.get(editor)?.cycle(1); }
}

export class ShowPreviousInlineSuggestionAction extends EditorAction {
	constructor() {
		super({
			id: showPreviousInlineSuggestionActionId, label: localize2('inlineSuggest.previous', 'Show Previous Inline Suggestion'), precondition: suggestionVisible,
			kbOpts: { primary: KeyMod.Alt | KeyCode.BracketLeft, weight: KeybindingWeight.EditorContrib, kbExpr: editorFocused },
		});
	}
	run(_accessor: ServicesAccessor, editor: ICodeEditor): void { InlineCompletionsController.get(editor)?.cycle(-1); }
}

export class AcceptInlineCompletionAlternativeAction extends EditorAction {
	constructor() {
		super({
			id: inlineSuggestCommitAlternativeActionId,
			label: localize2('inlineEdit.rename', 'Rename Symbol'),
			precondition: ContextKeyExpr.and(editVisible, InlineCompletionContextKeys.inlineSuggestionAlternativeActionVisible.isEqualTo(true)),
			kbOpts: { primary: KeyMod.Shift | KeyCode.Tab, weight: KeybindingWeight.EditorContrib + 2, kbExpr: editorFocused },
		});
	}
	async run(_accessor: ServicesAccessor, editor: ICodeEditor): Promise<void> {
		await InlineCompletionsController.get(editor)?.acceptAlternativeAction();
	}
}

class RenameSymbolAction extends EditorAction {
	constructor() {
		super({ id: renameSymbolCommandId, label: localize2('inlineEdit.rename', 'Rename Symbol'), precondition: InlineCompletionContextKeys.inlineSuggestionAlternativeActionVisible.isEqualTo(true) });
	}
	async run(_accessor: ServicesAccessor, editor: ICodeEditor): Promise<void> {
		await InlineCompletionsController.get(editor)?.acceptAlternativeAction();
	}
}

registerEditorAction(RenameSymbolAction);
registerEditorAction(AcceptInlineCompletionAlternativeAction);
registerEditorAction(JumpToNextInlineEdit);
registerEditorAction(AcceptNextWordOfInlineCompletion);
registerEditorAction(AcceptNextLineOfInlineCompletion);
registerEditorAction(ToggleInlineCompletionShowCollapsed);
registerEditorAction(ShowNextInlineSuggestionAction);
registerEditorAction(ShowPreviousInlineSuggestionAction);
registerEditorAction(TriggerInlineSuggestionAction);
registerEditorAction(AcceptInlineCompletion);
registerEditorAction(HideInlineCompletion);
