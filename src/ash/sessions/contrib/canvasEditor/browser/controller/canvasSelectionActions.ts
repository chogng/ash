import { Keybinding, logicalKey, physicalKey } from '../../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../../nls.js';
import { type IAction2Options, MenusRegistry } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, type ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { toggleArtifactDetails } from '../../../artifact/browser/artifactProperties.js';
import { registerTextAlignment, registerTextColor, registerTextLists, registerTextMarks, registerTextStyle, textList, registerTextComment, textLinked } from '../../../artifact/browser/artifactTextActions.js';
import { registerCanvasEditorContribution } from '../canvasEditorBrowser.js';
import type { CanvasWorkingCopy } from '../canvasWorkingCopy.js';
import { canvasTextKind, canvasTextSelection, CanvasTextToolbar, canvasSingleLink, canvasTextRange } from '../widget/canvasTextToolbar.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { commentChord, registerArtifactCommentActions, registerArtifactClipboardActions } from '../../../artifact/browser/artifactContextActions.js';
import { canvasCanComment, canvasObjectSelection, canvasCanLink, canvasObjectLinked, canvasCanModify, canvasCanReplace, canvasCopied, canvasEditable, canvasHasSelection, canvasObjectType, canvasPropertiesCopied } from '../widget/canvasObjectContext.js';
import { canvasShortcut } from '../canvasEditorActions.js';
import { canvasSelectionShortcut, registerCanvasAction } from './canvasActions.js';
import { registerArtifactLinkCommands, runArtifactLinkCommand, textLinkPlacement } from '../../../artifact/browser/artifactLinkCommands.js';
import { canvasLinkTargets } from '../canvasFrameNavigator.js';
import { canvasObjectLink } from '../../common/model/canvasInteractions.js';
import { getWindow, getWindowId } from '../../../../../base/browser/dom.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';

function registerCanvasTextAction(desc: IAction2Options, run: (bar: CanvasTextToolbar) => unknown): void {
	registerCanvasAction(desc, editor => {
		const bar = editor.getContribution(CanvasTextToolbar);
		if (bar?.shape) return run(bar);
		return undefined;
	});
}

export function registerCanvasTextTool(kind: CanvasWorkingCopy['kind'], desc: Pick<IAction2Options, 'id' | 'title' | 'icon'>, run: (bar: CanvasTextToolbar) => void, condition?: ContextKeyExpression): void {
	const when = ContextKeyExpr.and(canvasTextSelection.isEqualTo(true), canvasTextKind.isEqualTo(kind), condition);
	registerCanvasTextAction({ ...desc, precondition: when, menu: { id: Menus.CanvasTextToolbar, group: 'navigation_3', order: 2, when } }, run);
}

registerCanvasEditorContribution(CanvasTextToolbar);
const text = canvasTextSelection.isEqualTo(true);
const textMenu = Menus.CanvasTextToolbar;
const target = { menu: textMenu, when: text, editable: text };
const prefix = 'sessions.design.text.';
registerTextStyle(target);
registerTextMarks(target, {
	bold: prefix + 'bold', italic: prefix + 'italic', underline: prefix + 'underline', strikethrough: prefix + 'strikethrough',
}, (desc, mark) => {
	const keybinding = mark === 'strikethrough' ? undefined : {
		primary: Keybinding.single(logicalKey({ bold: 'b', italic: 'i', underline: 'u' }[mark], { primaryKey: true })),
		when: ContextKeyExpr.has('sessionsDesignTextEditing'), priority: 1000,
	};
	registerCanvasTextAction({ ...desc, keybinding }, bar => bar.toggle(mark));
});
registerTextColor(target);
registerTextLists(target, { bullet: prefix + 'bullet', number: prefix + 'number' }, (desc, value) =>
	registerCanvasTextAction(desc, bar => bar.format({ listType: bar.context.contextKeys.getValue(textList.key) === value ? 'none' : value })));
registerTextAlignment(target, prefix, (desc, textAlign) => registerCanvasTextAction(desc, bar => bar.format({ textAlign })));
MenusRegistry.appendMenuItem(textMenu, {
	command: { id: toggleArtifactDetails, title: localize('sessions.artifacts.canvas.textProperties', 'Text properties'), icon: Lxicon.settings },
	group: 'navigation_3', order: 1, when: text,
});

const comment = 'sessions.canvas.object.comment';

const canComment = canvasCanComment.isEqualTo(true);
registerTextComment({ menu: Menus.CanvasTextToolbar, when: text, editable: canComment }, comment, desc => {
	const command = { ...desc, keybinding: canvasSelectionShortcut(commentChord) };
	for (const menu of [Menus.CanvasContext, Menus.CanvasObjectContext, Menus.CanvasTextContext]) {
		registerArtifactCommentActions({ menu, when: canComment, order: 20 }, command);
	}
	MenusRegistry.appendMenuItem(Menus.CanvasObjectToolbar, {
		command, group: 'navigation_3', order: 0, when: ContextKeyExpr.and(canvasObjectSelection.isEqualTo(true), canComment),
	});
	registerCanvasAction(command, (editor, _accessor, target) => {
		const text = editor.getContribution(CanvasTextToolbar);
		editor.comments.openSelection(target?.point, text?.commentAnchor);
	});
});
// Keep existing text-toolbar callers, including the original Slides command.
CommandsRegistry.register('sessions.design.text.comment', (accessor, target) => {
	if (target instanceof CanvasTextToolbar) return accessor.get(ICommandService).executeCommand(comment, target);
	return undefined;
});

registerArtifactLinkCommands({
	prefix: 'sessions.design.text', contexts: [Menus.CanvasObjectContext, Menus.CanvasTextContext],
	toolbarPlacement: textLinkPlacement, toolbar: Menus.CanvasTextToolbar, toolbarVisible: text, properties: Menus.CanvasObjectLinkProperties,
	available: text, editable: text, linked: textLinked, single: canvasSingleLink,
	keybinding: canvasSelectionShortcut(logicalKey('k', { primaryKey: true })),
}, (command, operation) => registerCanvasAction(command, (editor, accessor) => {
	const selection = editor.getContribution(CanvasTextToolbar)?.selectedLink;
	if (!selection) return;
	return runArtifactLinkCommand(accessor, operation, canvasLinkTargets.getTargets(editor), {
		...selection, isCurrent: editor.captureSelection(), didCopy: () => editor.clipboard.clear(),
	});
}));

const available = canvasCanLink.isEqualTo(true);
registerArtifactLinkCommands({
	prefix: 'sessions.canvas.object', contexts: [Menus.CanvasObjectContext],
	toolbar: Menus.CanvasObjectToolbar, properties: Menus.CanvasObjectLinkProperties,
	available, editable: available, linked: canvasObjectLinked,
	toolbarVisible: ContextKeyExpr.and(available, canvasObjectSelection.isEqualTo(true))!,
	keybinding: canvasShortcut(logicalKey('k', { primaryKey: true })),
}, (command, operation) => registerCanvasAction(command, (editor, accessor) => {
	const shape = editor.objectContext.current?.[0];
	const link = shape && canvasObjectLink(shape);
	if (!shape || !link) return;
	return runArtifactLinkCommand(accessor, operation, canvasLinkTargets.getTargets(editor), {
		href: link.href, anchor: operation === 'edit' ? editor.objectToolbar.selectionAnchor?.horizontalAnchor : undefined, isCurrent: editor.captureSelection(),
		setLink: href => editor.objectContext.setLink(href),
		didCopy: () => editor.clipboard.clear(), focus: () => editor.focus(),
	});
}));

const range = canvasTextRange.isEqualTo(true);
registerArtifactClipboardActions({ menu: Menus.CanvasTextContext, when: text }, {
	cut: { id: 'sessions.design.text.cut', precondition: ContextKeyExpr.and(text, range) },
	copy: { id: 'sessions.design.text.copy', precondition: ContextKeyExpr.and(text, range) },
	paste: { id: 'sessions.design.text.paste', precondition: text },
}, (command, operation) => registerCanvasAction(command, async (editor, accessor, target) => {
	if (!editor.text.editingId || !target) return;
	editor.text.focus();
	// Deliver the native event to CanvasTextEditor so rich text stays separate from objects.
	if (operation !== 'paste') {
		editor.domNode.ownerDocument.execCommand(operation);
		return;
	}
	const clipboard = accessor.get(IClipboardService);
	const id = getWindowId(getWindow(editor.domNode));
	const triggered = id === undefined ? undefined : clipboard.triggerPaste(id);
	if (triggered) return triggered;
	const words = await clipboard.readText();
	if (words && target.isCurrent()) editor.text.insertText(words);
}));

const menu = { id: Menus.CanvasObjectContext, group: '3_copy' };
const selected = canvasHasSelection.isEqualTo(true);
const modify = canvasCanModify.isEqualTo(true);
const copied = canvasCopied.isEqualTo(true);
registerArtifactClipboardActions({ menu: menu.id, keybinding: canvasShortcut }, {
	cut: { id: 'sessions.canvas.object.cut', precondition: modify },
	copy: { id: 'sessions.canvas.object.copy', precondition: selected },
	paste: {
		id: 'sessions.canvas.object.paste', precondition: canvasEditable.isEqualTo(true), menuPrecondition: copied,
		order: 3, additionalMenu: { menu: Menus.CanvasContext },
	},
}, (command, operation) => registerCanvasAction(command, editor =>
	operation === 'paste' ? editor.clipboard.paste(false) : editor.clipboard.copy(operation === 'cut')));
registerCanvasAction({
	id: 'sessions.canvas.object.replace', title: localize2('sessions.artifacts.canvas.pasteReplace', 'Paste to replace'),
	precondition: ContextKeyExpr.and(canvasCanReplace.isEqualTo(true), copied), menu: { ...menu, order: 4 },
}, editor => editor.clipboard.paste(true));
const single = ContextKeyExpr.notEquals(canvasObjectType.key, 'multiple');
registerCanvasAction({
	id: 'sessions.canvas.object.copyProperties', title: localize2('sessions.artifacts.canvas.copyProperties', 'Copy properties'),
	precondition: ContextKeyExpr.and(selected, single),
	menu: [{ ...menu, order: 6, when: single }, { id: Menus.CanvasObjectToolbar, group: '2_properties', order: 0, when: ContextKeyExpr.and(canvasObjectSelection.isEqualTo(true), single) }],
	keybinding: canvasShortcut(physicalKey('KeyC', { primaryKey: true, altKey: true })),
}, editor => editor.clipboard.copyProperties());
const properties = canvasPropertiesCopied.isEqualTo(true);
registerCanvasAction({
	id: 'sessions.canvas.object.pasteProperties', title: localize2('sessions.artifacts.canvas.pasteProperties', 'Paste properties'),
	precondition: ContextKeyExpr.and(modify, properties),
	menu: [{ ...menu, order: 7, when: properties }, { id: Menus.CanvasObjectToolbar, group: '2_properties', order: 1, when: ContextKeyExpr.and(canvasObjectSelection.isEqualTo(true), properties) }],
	keybinding: canvasShortcut(physicalKey('KeyV', { primaryKey: true, altKey: true })),
}, editor => editor.clipboard.pasteProperties());
