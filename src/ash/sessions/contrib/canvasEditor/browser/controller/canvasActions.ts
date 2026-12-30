import { Keybinding, logicalKey, physicalKey, type KeybindingChord } from '../../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../../nls.js';
import { type IAction2Options, MenusRegistry, Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, type ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { toggleArtifactDetails } from '../../../artifact/browser/artifactProperties.js';
import { registerTextAlignment, registerTextColor, registerTextLists, registerTextMarks, registerTextStyle, textList, registerTextComment, textLinked } from '../../../artifact/browser/artifactTextActions.js';
import { registerCanvasEditorContribution } from '../canvasEditorBrowser.js';
import type { CanvasWorkingCopy } from '../canvasWorkingCopy.js';
import { canvasTextKind, canvasTextSelection, CanvasTextToolbar, canvasSingleLink, canvasTextRange } from '../widget/canvasTextToolbar.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { commentChord, registerArtifactCommentActions, registerArtifactClipboardActions } from '../../../artifact/browser/artifactContextActions.js';
import { canvasCanComment, canvasObjectSelection, canvasCanLink, canvasObjectLinked, canvasCanModify, canvasCanReplace, canvasCopied, canvasEditable, canvasHasSelection, canvasObjectType, canvasPropertiesCopied, canvasCanRedo, canvasCanRetrySave, canvasCanSelectAll, canvasCanUndo, canvasHasContent, canvasStandalone, type CanvasMenuTarget } from '../widget/canvasObjectContext.js';
import { canvasShortcut } from '../canvasEditorActions.js';
import { registerArtifactLinkCommands, runArtifactLinkCommand, textLinkPlacement } from '../../../artifact/browser/artifactLinkCommands.js';
import { canvasLinkTargets } from '../canvasFrameNavigator.js';
import { canvasObjectLink } from '../../common/model/canvasInteractions.js';
import { getWindow, getWindowId } from '../../../../../base/browser/dom.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { CanvasEditorWidget } from '../widget/canvasEditorWidget.js';
import { getFocusedCanvasEditor } from '../canvasEditorService.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit, CanvasOpenDocumentMenu, CanvasWorkspace } from '../canvasWorkspace.js';

export function canvasSelectionShortcut(key: KeybindingChord) {
	const shortcut = canvasShortcut(key);
	return { ...shortcut, when: ContextKeyExpr.or(shortcut.when, ContextKeyExpr.has('sessionsDesignTextEditing')) };
}

/**
 * Menus carry their owner. Only shortcuts may fall back to the focused canvas or Layers tree.
 * History and file recovery also work outside the normal editing session.
 */
export function registerCanvasAction(
	options: IAction2Options,
	run: (editor: CanvasEditorWidget, accessor: ServicesAccessor, target: CanvasMenuTarget | undefined, fromShortcut: boolean) => unknown,
	scope: 'editing' | 'editor' = 'editing',
): void {
	registerAction2(class extends Action2 {
		constructor() { super(options); }
		override run(accessor: ServicesAccessor, source?: unknown, target?: CanvasMenuTarget) {
			const fromShortcut = source === undefined && !!options.keybinding;
			if (fromShortcut) source = getFocusedCanvasEditor(accessor);
			if (scope === 'editing') {
				if (source instanceof CanvasWorkspace) source = source.canvasEditor;
				if (source instanceof CanvasTextToolbar) {
					if (!source.shape) return undefined;
					source = source.context;
				}
			}
			if (!(source instanceof CanvasEditorWidget)) return undefined;
			if (scope === 'editing') {
				if (!source.isCanvasEditing || source.workingCopy.isBusy) return undefined;
				// A shortcut can run before the last browser selectionchange.
				source.text.syncSelection();
			}
			if (!source.canRun(options.precondition) || target && !target.isCurrent()) return undefined;
			return run(source, accessor, target, fromShortcut);
		}
	});
}

// Menu availability refers to the committed model. Keyboard undo also handles uncommitted text and presentation edits.
const editing = ContextKeyExpr.or(ContextKeyExpr.has('sessionsDesignCanvasActive'), ContextKeyExpr.has('sessionsDesignTextEditing'));
const history = ContextKeyExpr.or(editing, ContextKeyExpr.has('sessionsCanvasPresentationFocused'));
for (const [id, title, available, key, group, order] of [
	['undo', localize2('sessions.design.undo', 'Undo'), canvasCanUndo, 'z', '1_state', 0],
	['redo', localize2('sessions.design.redo', 'Redo'), canvasCanRedo, 'z', '1_state', 1],
	['selectAll', localize2('sessions.design.selectAll', 'Select all'), canvasCanSelectAll, 'a', '2_organize', 0],
] as const) {
	const command = { id: 'sessions.design.' + id, title };
	MenusRegistry.appendMenuItem(Menus.CanvasContext, { command: { ...command, precondition: available.isEqualTo(true) }, group, order });
	registerCanvasAction({
		...command,
		keybinding: {
			primary: Keybinding.single(logicalKey(key, { primaryKey: true, shiftKey: id === 'redo' })),
			secondary: id === 'redo' ? [Keybinding.single(logicalKey('y', { primaryKey: true }))] : undefined,
			when: id === 'selectAll' ? editing : history, priority: 1000,
		},
	}, editor => editor[id](), 'editor');
}

registerCanvasAction({
	id: 'sessions.design.save', title: localize2('sessions.design.save', 'Save design'),
	keybinding: { primary: Keybinding.single(logicalKey('s', { primaryKey: true })), when: ContextKeyExpr.has('sessionsDesignCanvasActive'), priority: 1000 },
}, async editor => {
	if (editor.workingCopy.automaticallySaves) await editor.workingCopy.flushAutoSave();
	else await editor.saveDocument();
}, 'editor');

const activeWorkspace = ContextKeyExpr.has(ActiveArtifactWorkspace.key);
registerCanvasAction({
	id: 'sessions.artifacts.canvas.open', title: localize2('sessions.artifacts.open', 'Open document'),
	precondition: ContextKeyExpr.and(ArtifactWorkspaceCanEdit.isEqualTo(true), activeWorkspace, ContextKeyExpr.has(CanvasOpenDocumentMenu.key)),
	menu: [Menus.ArtifactEditorToolbar, Menus.ArtifactFloatingToolbar].map(menu => ({
		id: menu, group: 'file', when: ContextKeyExpr.and(activeWorkspace, CanvasOpenDocumentMenu.isEqualTo(menu.id)),
	})),
}, editor => editor.runFileOperation(() => editor.workingCopy.openDocument()));

const fileMenu = { id: Menus.CanvasContext, group: '4_manage' };
registerCanvasAction({
	id: 'sessions.design.saveCopy', title: localize2('sessions.design.saveCopy', 'Save a copy'),
	menu: { ...fileMenu, order: 1, when: ContextKeyExpr.or(ContextKeyExpr.not('sessionsCanvasPageBased'), canvasHasContent.isEqualTo(true)) },
}, editor => editor.runFileOperation(async () => { await editor.workingCopy.saveCopy(); }));
registerCanvasAction({
	id: 'sessions.design.export', title: localize2('sessions.design.export', 'Export SVG'),
	precondition: canvasHasContent.isEqualTo(true), menu: { ...fileMenu, order: 2, when: ContextKeyExpr.not('sessionsCanvasPageBased') },
}, editor => editor.runFileOperation(() => editor.workingCopy.exportDocument()));
registerCanvasAction({
	id: 'sessions.design.open', title: localize2('sessions.design.open', 'Open design'),
	precondition: canvasStandalone.isEqualTo(true), menu: { ...fileMenu, order: 0, when: canvasStandalone.isEqualTo(true) },
}, editor => editor.runFileOperation(() => editor.workingCopy.openDocument()));
registerCanvasAction({
	id: 'sessions.design.retrySave', title: localize2('sessions.design.retrySave', 'Retry saving'),
	precondition: canvasCanRetrySave.isEqualTo(true),
	menu: [Menus.CanvasContext, Menus.ArtifactContext].map(id => ({ id, group: '4_manage', order: 4, when: canvasCanRetrySave.isEqualTo(true) })),
}, editor => {
	const { workingCopy } = editor;
	if (workingCopy.needsSaveRetry && !workingCopy.isRestoring) return workingCopy.flushAutoSave();
	return undefined;
}, 'editor');

/** Layer shortcuts can originate in the Layers tree. An explicit source always wins over keyboard focus. */
export function registerCanvasLayoutAction(
	command: IAction2Options, key: KeybindingChord, run: (editor: CanvasEditorWidget) => unknown, alternate?: KeybindingChord,
): void {
	const layers = ContextKeyExpr.has('sessionsDesignLayersFocused');
	registerCanvasAction({
		...command,
		// The external Layers tree has its own context. Check its editor's selection at dispatch.
		precondition: command.precondition && ContextKeyExpr.or(command.precondition, layers),
		keybinding: {
			primary: Keybinding.single(key), secondary: alternate ? [Keybinding.single(alternate)] : undefined,
			when: ContextKeyExpr.or(ContextKeyExpr.has('sessionsDesignCanvasActive'), layers), priority: 1000,
		},
	}, (editor, _accessor, _target, fromShortcut) => {
		if (!editor.objectContext.current || editor.isGesturing || !editor.canRun(command.precondition)) return;
		const result = run(editor);
		if (!fromShortcut) editor.focus();
		return result;
	});
}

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
		href: link.href, anchor: operation === 'edit' ? editor.objectContext.selectionAnchor?.horizontalAnchor : undefined, isCurrent: editor.captureSelection(),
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
