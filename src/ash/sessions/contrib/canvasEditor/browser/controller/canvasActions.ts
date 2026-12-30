import { localize2 } from '../../../../../nls.js';
import { Action2, MenusRegistry, registerAction2, type IAction2Options } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { canvasCanRedo, canvasCanRetrySave, canvasCanSelectAll, canvasCanUndo, canvasHasContent, canvasStandalone } from '../widget/canvasObjectContext.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { CanvasEditorWidget } from '../widget/canvasEditorWidget.js';
import { canvasShortcut } from '../canvasEditorActions.js';
import { Keybinding, logicalKey, type KeybindingChord } from '../../../../../base/common/keybindings.js';
import { getFocusedCanvasEditor } from '../canvasEditorService.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit, CanvasOpenDocumentMenu, CanvasWorkspace } from '../canvasWorkspace.js';
import type { CanvasMenuTarget } from '../widget/canvasContextMenu.js';
import { CanvasTextToolbar } from '../widget/canvasTextToolbar.js';

export function canvasSelectionShortcut(key: KeybindingChord) {
	const shortcut = canvasShortcut(key);
	return { ...shortcut, when: ContextKeyExpr.or(shortcut.when, ContextKeyExpr.has('sessionsDesignTextEditing')) };
}

/** Menu actions receive their owner. Only keyboard commands can fall back to the focused editor. */
function resolveCanvasActionTarget(
	accessor: ServicesAccessor, options: IAction2Options, source?: unknown, target?: CanvasMenuTarget,
): CanvasEditorWidget | undefined {
	if (source === undefined && options.keybinding) source = getFocusedCanvasEditor(accessor);
	if (source instanceof CanvasWorkspace) source = source.canvasEditor;
	if (source instanceof CanvasTextToolbar) {
		if (!source.shape) return undefined;
		source = source.context;
	}
	if (!(source instanceof CanvasEditorWidget) || !source.isCanvasEditing || source.workingCopy.isBusy) return undefined;
	// A shortcut can run before the browser dispatches the last selectionchange.
	source.text.syncSelection();
	return source.canRun(options.precondition) && (!target || target.isCurrent()) ? source : undefined;
}

export function registerCanvasAction(
	options: IAction2Options,
	run: (editor: CanvasEditorWidget, accessor: ServicesAccessor, target?: CanvasMenuTarget) => unknown,
): void {
	registerAction2(class extends Action2 {
		constructor() { super(options); }
		override run(accessor: ServicesAccessor, source?: unknown, target?: CanvasMenuTarget) {
			const editor = resolveCanvasActionTarget(accessor, options, source, target);
			if (editor) return run(editor, accessor, target);
			return undefined;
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
	registerAction2(class extends Action2 {
		constructor() {
			super({
				...command, keybinding: {
					primary: Keybinding.single(logicalKey(key, { primaryKey: true, shiftKey: id === 'redo' })),
					secondary: id === 'redo' ? [Keybinding.single(logicalKey('y', { primaryKey: true }))] : undefined,
					when: id === 'selectAll' ? editing : history, priority: 1000,
				}
			});
		}
		override run(accessor: ServicesAccessor, source?: unknown, target?: CanvasMenuTarget): void {
			const editor = source === undefined ? getFocusedCanvasEditor(accessor) : source;
			if (editor instanceof CanvasEditorWidget && editor.canRun(undefined) && (!target || target.isCurrent())) editor[id]();
		}
	});
}

registerAction2(class SaveCanvas extends Action2 {
	constructor() {
		super({
			id: 'sessions.design.save', title: localize2('sessions.design.save', 'Save design'),
			keybinding: { primary: Keybinding.single(logicalKey('s', { primaryKey: true })), when: ContextKeyExpr.has('sessionsDesignCanvasActive'), priority: 1000 },
		});
	}
	override async run(accessor: ServicesAccessor, source?: unknown): Promise<void> {
		const editor = source === undefined ? getFocusedCanvasEditor(accessor) : source;
		if (!(editor instanceof CanvasEditorWidget) || !editor.canRun(undefined)) return;
		if (editor.workingCopy.automaticallySaves) await editor.workingCopy.flushAutoSave();
		else await editor.saveDocument();
	}
});

const activeWorkspace = ContextKeyExpr.has(ActiveArtifactWorkspace.key);
registerCanvasAction({
	id: 'sessions.artifacts.canvas.open', title: localize2('sessions.artifacts.open', 'Open document'),
	precondition: ContextKeyExpr.and(ArtifactWorkspaceCanEdit.isEqualTo(true), activeWorkspace, ContextKeyExpr.has(CanvasOpenDocumentMenu.key)),
	menu: [Menus.ArtifactEditorToolbar, Menus.ArtifactFloatingToolbar].map(menu => ({
		id: menu, group: 'file', when: ContextKeyExpr.and(activeWorkspace, CanvasOpenDocumentMenu.isEqualTo(menu.id)),
	})),
}, editor => editor.runFileOperation(() => editor.workingCopy.openDocument()));

const menu = { id: Menus.CanvasContext, group: '4_manage' };
registerCanvasAction({
	id: 'sessions.design.saveCopy', title: localize2('sessions.design.saveCopy', 'Save a copy'),
	menu: { ...menu, order: 1, when: ContextKeyExpr.or(ContextKeyExpr.not('sessionsCanvasPageBased'), canvasHasContent.isEqualTo(true)) },
}, editor => editor.runFileOperation(() => editor.workingCopy.saveCopy()));
registerCanvasAction({
	id: 'sessions.design.export', title: localize2('sessions.design.export', 'Export SVG'),
	precondition: canvasHasContent.isEqualTo(true), menu: { ...menu, order: 2, when: ContextKeyExpr.not('sessionsCanvasPageBased') },
}, editor => editor.runFileOperation(() => editor.workingCopy.exportDocument()));
registerCanvasAction({
	id: 'sessions.design.open', title: localize2('sessions.design.open', 'Open design'),
	precondition: canvasStandalone.isEqualTo(true), menu: { ...menu, order: 0, when: canvasStandalone.isEqualTo(true) },
}, editor => editor.runFileOperation(() => editor.workingCopy.openDocument()));
registerAction2(class RetryCanvasSave extends Action2 {
	constructor() {
		super({
			id: 'sessions.design.retrySave', title: localize2('sessions.design.retrySave', 'Retry saving'),
			precondition: canvasCanRetrySave.isEqualTo(true),
			menu: [Menus.CanvasContext, Menus.ArtifactContext].map(id => ({ id, group: '4_manage', order: 4, when: canvasCanRetrySave.isEqualTo(true) })),
		});
	}
	override run(_accessor: ServicesAccessor, source?: unknown) {
		if (source instanceof CanvasEditorWidget && source.canRun(this.desc.precondition) && source.workingCopy.needsSaveRetry && !source.workingCopy.isRestoring) {
			return source.workingCopy.flushAutoSave();
		}
		return undefined;
	}
});

/** Layer shortcuts can originate in the Layers tree. An explicit source always wins over keyboard focus. */
export function registerCanvasLayoutAction(
	command: IAction2Options, key: KeybindingChord, run: (editor: CanvasEditorWidget) => unknown, alternate?: KeybindingChord,
): void {
	const layers = ContextKeyExpr.has('sessionsDesignLayersFocused');
	registerAction2(class extends Action2 {
		constructor() {
			super({
				...command,
				// The external Layers tree has its own context. Check its editor's selection at dispatch.
				precondition: command.precondition && ContextKeyExpr.or(command.precondition, layers),
				keybinding: {
					primary: Keybinding.single(key), secondary: alternate ? [Keybinding.single(alternate)] : undefined,
					when: ContextKeyExpr.or(ContextKeyExpr.has('sessionsDesignCanvasActive'), layers), priority: 1000,
				},
			});
		}
		override run(accessor: ServicesAccessor, source?: unknown, target?: CanvasMenuTarget) {
			const editor = resolveCanvasActionTarget(accessor, command, source === undefined ? getFocusedCanvasEditor(accessor) : source, target);
			if (!editor?.objectContext.current || editor.isGesturing) return;
			const result = run(editor);
			if (source !== undefined) editor.focus();
			return result;
		}
	});
}
