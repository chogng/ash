import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import type { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { EditorAction, EditorCommand, registerEditorAction, registerEditorCommand, type ServicesAccessor } from '../../../../editor/browser/editorExtensions.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { Range } from '../../../../editor/common/core/range.js';
import { localize, localize2 } from '../../../../nls.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IMarkerService } from '../../../../platform/markers/common/markers.js';
import { ACTION_ASK_IN_CHAT, ACTION_START, CTX_INLINE_CHAT_HAS_PROPOSAL, CTX_INLINE_CHAT_REQUEST_IN_PROGRESS, CTX_INLINE_CHAT_VISIBLE, IInlineChatSessionService, INLINE_CHAT_ID } from '../common/inlineChat.js';
import { editorContext, type InlineChatController } from './inlineChatController.js';

const enabled = ContextKeyExpr.and(EditorContextKeys.writable, ContextKeyExpr.not(EditorContextKeys.editorSimpleInput.key), ContextKeyExpr.not(EditorContextKeys.hasMultipleSelections.key), ContextKeyExpr.not('config.chat.disableAIFeatures'));

for (const [id, action, when, primary] of [
	['inlineChat2.keep', 'keep', CTX_INLINE_CHAT_HAS_PROPOSAL.isEqualTo(true), KeyMod.CtrlCmd | KeyCode.Enter],
	['inlineChat2.close', 'close', CTX_INLINE_CHAT_REQUEST_IN_PROGRESS.isEqualTo(false), KeyCode.Escape],
	['inlineChat2.cancel', 'cancel', CTX_INLINE_CHAT_REQUEST_IN_PROGRESS.isEqualTo(true), KeyCode.Escape],
	['inlineChat2.continueInChat', 'continue', CTX_INLINE_CHAT_REQUEST_IN_PROGRESS.isEqualTo(false), undefined],
	['inlineChat2.rephrase', 'rephrase', CTX_INLINE_CHAT_HAS_PROPOSAL.isEqualTo(true), undefined],
	['inlineChat.focus', 'focus', undefined, undefined],
] as const) {
	registerEditorCommand(new class extends EditorCommand {
		constructor() {
			super({
				id, precondition: ContextKeyExpr.and(CTX_INLINE_CHAT_VISIBLE.isEqualTo(true), when),
				kbOpts: primary ? { primary, weight: KeybindingWeight.WorkbenchContrib } : undefined,
			});
		}
		runEditorCommand(_accessor: ServicesAccessor, editor: ICodeEditor): void | Promise<void> {
			const controller = editor.getContribution<InlineChatController>(INLINE_CHAT_ID);
			if (action === 'focus') controller?.start();
			else return controller?.run(action);
		}
	});
}

registerEditorAction(class StartSessionAction extends EditorAction {
	constructor() {
		super({
			id: ACTION_START, label: localize2('inlineChat.start', 'Start Inline Chat'), precondition: enabled,
			contextMenuOpts: { group: '1_modification', order: 1 },
			kbOpts: { primary: KeyMod.CtrlCmd | KeyCode.KeyI, kbExpr: EditorContextKeys.editorTextFocus.isEqualTo(true), weight: KeybindingWeight.WorkbenchContrib },
		});
	}
	run(_accessor: ServicesAccessor, editor: ICodeEditor): void {
		editor.getContribution<InlineChatController>(INLINE_CHAT_ID)?.start();
	}
});

registerEditorAction(class AskInChatAction extends EditorAction {
	constructor() {
		super({
			id: ACTION_ASK_IN_CHAT, label: localize2('inlineChat.ask', 'Ask in Chat'), precondition: ContextKeyExpr.and(enabled, EditorContextKeys.hasNonEmptySelection.isEqualTo(true)),
			contextMenuOpts: { group: '1_modification', order: 2 },
		});
	}
	async run(accessor: ServicesAccessor, editor: ICodeEditor): Promise<void> {
		const model = editor.getModel();
		const selection = editor.getSelection();
		if (model && selection) await accessor.get(IInlineChatSessionService).askInChat(editorContext(model, selection, ''));
	}
});

registerEditorAction(class FixDiagnosticsAction extends EditorAction {
	constructor() {
		super({ id: 'inlineChat.fixDiagnostics', label: localize2('inlineChat.fix', 'Fix with Inline Chat'), precondition: enabled });
	}
	run(accessor: ServicesAccessor, editor: ICodeEditor): void {
		const model = editor.getModel();
		const selection = editor.getSelection();
		if (!model || !selection) return;
		const markers = accessor.get(IMarkerService).read({ resource: model.uri }).filter(marker => Range.areIntersectingOrTouching(marker, selection));
		const first = markers[0];
		editor.getContribution<InlineChatController>(INLINE_CHAT_ID)?.start(
			first ? localize('inlineChat.fixProblems', 'Fix these problems:\n{0}', markers.map(marker => marker.message).join('\n')) : localize('inlineChat.fixCode', 'Fix the problem in this code.'),
			selection.isEmpty() && first ? model.validateRange(first) : selection,
		);
	}
});
