import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { logicalKey } from '../../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../../nls.js';
import { MenusRegistry } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, type ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import type { ChatContextAttachment } from '../../../../../workbench/services/chat/common/chatContextService.js';
import { appendArtifactToChatDraft } from '../../../artifact/browser/artifactConversationActions.js';
import { registerArtifactAskActions } from '../../../artifact/browser/artifactContextActions.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { layerName, canvasShapeLabel, describeCanvasShape } from '../../common/model/canvasShapes.js';
import type { CanvasWorkingCopy } from '../canvasWorkingCopy.js';
import { canvasAIEnabled, canvasEditable, canvasHasSelection, canvasObjectSelection, canvasObjectWorkspace } from '../widget/canvasObjectContext.js';
import { canvasTextSelection } from '../widget/canvasTextToolbar.js';
import type { CanvasEditorWidget } from '../widget/canvasEditorWidget.js';
import { canvasSelectionShortcut, registerCanvasAction } from './canvasActions.js';

interface CanvasSelectionAttachment {
	readonly kind: string;
	readonly data: Readonly<Record<string, string>>;
}

interface CanvasAskOptions {
	readonly when?: ContextKeyExpression;
	readonly hasBottomInput?: boolean;
	label?(shape: CanvasShape): string | undefined;
	context?(editor: CanvasEditorWidget, selected: readonly CanvasShape[]): {
		readonly title?: string;
		readonly objects?: readonly CanvasShape[];
		readonly attachment?: CanvasSelectionAttachment;
	};
}

function visibleArtwork(shapes: readonly CanvasShape[]): CanvasShape[] {
	return shapes.flatMap(shape => {
		if (shape.visible === false) return [];
		return shape.kind === 'frame' || shape.kind === 'group' ? [shape, ...visibleArtwork(shape.children)] : [shape];
	});
}

function selectionAttachment(
	editor: CanvasEditorWidget, selected: readonly CanvasShape[], artwork: readonly CanvasShape[],
	options: CanvasAskOptions, attachment?: CanvasSelectionAttachment,
): ChatContextAttachment {
	const { workingCopy, text } = editor;
	const range = text.range;
	const selection = selected.map(shape => {
		const part = text.editingId === shape.id && range && range.start < range.end ? range : undefined;
		const label = (options.label?.(shape) || layerName(shape)).replace(/\s+/gu, ' ').trim() || canvasShapeLabel(shape);
		return { id: shape.id, kind: shape.kind, label: label.replace(/^(.{64}).+$/u, '$1…'), ...(part && { range: part }) };
	});
	const name = selection.length === 1 ? selection[0].label : localize('sessions.artifacts.canvas.selectedObjects', '{0} selected objects', selection.length);
	const tooltip = new MarkdownString().appendText(selection.map(item => item.label).join('\n'));
	// A standalone canvas has no bound document to inspect later. Capture only the selected artwork.
	const snapshot = !workingCopy.artifactKind ? artwork.map(shape => {
		const { id, kind, x, y, width, height, rotation, fill } = shape;
		return {
			id, kind, x, y, width, height, rotation, fill, name: shape.name,
			...(kind === 'text' && { text: shape.text }),
			...(kind === 'image' && { assetId: shape.assetId, assetVersionId: shape.assetVersionId }),
			...((kind === 'frame' || kind === 'group') && { children: shape.children.filter(child => child.visible !== false).map(child => child.id) }),
		};
	}) : undefined;
	const content = JSON.stringify({ documentId: workingCopy.model.value.documentId, kind: workingCopy.kind, ...attachment?.data, selection, snapshot });
	return { id: generateUuid(), kind: attachment?.kind ?? 'canvasSelection', iconPath: Lxicon.layers, name, tooltip, resolve: async () => ({ name, content }) };
}

export function canvasAskContext(editor: CanvasEditorWidget, options: CanvasAskOptions, instruction?: string) {
	const { workingCopy, text } = editor;
	const range = text.range;
	// Clip the active layer once so the label, snapshot and draft share the same text.
	const selected = editor.selectedShapes.map(shape =>
		shape.kind === 'text' && shape.id === text.editingId && range && range.start < range.end
			? { ...shape, text: shape.text.slice(range.start, range.end), name: undefined } : shape);
	if (selected.length ? !editor.canRun(canvasHasSelection.isEqualTo(true)) : editor.selection.ids.size) return;
	const scope = options.context?.(editor, selected);
	const objects = selected.length ? selected : scope?.objects ?? (workingCopy.artifactKind ? [] : workingCopy.model.value.shapes);
	const artwork = visibleArtwork(objects);
	const selection = selected.length ? selectionAttachment(editor, selected, artwork, options, scope?.attachment) : undefined;
	const lines = artwork.map((shape, index) => {
		if (shape.kind === 'text') return shape.text;
		if (editor.selection.ids.has(shape.id)) return describeCanvasShape(shape, index);
		return shape.name;
	});
	const draft = [instruction, workingCopy.name, scope?.title, ...lines.filter(value => value !== selection?.name)].filter(Boolean).join('\n');
	return { draft, selection };
}

export function askCanvas(editor: CanvasEditorWidget, accessor: ServicesAccessor, options: CanvasAskOptions, instruction?: string): Promise<void> | undefined {
	const context = canvasAskContext(editor, options, instruction);
	if (!context) return;
	return appendArtifactToChatDraft(accessor, context.draft + '\n', editor.captureSelection(), context.selection);
}

export function canvasAskCommandId(kind: CanvasWorkingCopy['kind']): string {
	return 'sessions.artifacts.' + kind + '.ask';
}

/** One command per document kind, shared by its menus, selection controls and shortcut. */
export function registerCanvasAskActions(kind: CanvasWorkingCopy['kind'], options: CanvasAskOptions = {}): void {
	const when = ContextKeyExpr.and(canvasObjectWorkspace.isEqualTo(kind), options.when);
	const command = {
		id: canvasAskCommandId(kind), title: localize2({ bundle: 'ash.artifacts', key: 'askAsh' }, 'Ask Ash'), icon: Lxicon.chat,
		precondition: ContextKeyExpr.and(when, canvasAIEnabled.isEqualTo(true), canvasEditable.isEqualTo(true)),
		keybinding: canvasSelectionShortcut(logicalKey('j', { primaryKey: true })),
	};
	for (const menu of [Menus.CanvasContext, Menus.CanvasObjectContext, Menus.CanvasTextContext]) {
		registerArtifactAskActions({ menu, when, order: 21 }, command);
	}
	for (const [menu, visible] of [[Menus.CanvasObjectToolbar, canvasObjectSelection], [Menus.CanvasTextToolbar, canvasTextSelection]] as const) {
		MenusRegistry.appendMenuItem(menu, {
			command, group: options.hasBottomInput ? '1_ask' : 'navigation_3', order: 3, when: ContextKeyExpr.and(when, visible.isEqualTo(true)),
		});
	}
	registerCanvasAction(command, (editor, accessor) => askCanvas(editor, accessor, options));
}
