import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { Keybinding, type KeybindingChord, logicalKey, physicalKey } from '../../../../base/common/keybindings.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, type IAction2Options, type MenuId, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { ChatContextAttachment } from '../../../../workbench/services/chat/common/chatContextService.js';
import { appendArtifactToChatDraft } from '../../artifact/browser/artifactConversationActions.js';
import { canvasShapeLabel, describeCanvasShape } from '../../canvasEditor/browser/canvasShapeDescription.js';
import { layerName } from '../../canvasEditor/browser/canvasLayersView.js';
import { ICanvasWorkingCopyService } from '../../canvasEditor/browser/canvasWorkingCopyService.js';
import { CanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import { flattenCanvasShapes, type CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { isInteractionUrl } from '../../canvasEditor/common/model/canvasInteractions.js';
import { slideShapes, type SlideShape } from './slideShapes.js';
import { SlideObjectContext } from './slideObjectActions.js';
import { slideToolShortcuts, SlidesToolContext } from './slidesTools.js';
import { SlidesActive } from './slidesView.js';
import { SlidesWorkspace, HasActiveSlide, SlidesEditable, SlidesPageContext } from './slidesWorkspace.js';

registerAction2(class AddSlideAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.artifacts.slides.add', title: localize2('sessions.artifacts.slides.add', 'Add slide'), icon: Lxicon.addLarge,
			precondition: SlidesEditable,
			menu: { id: Menus.ArtifactEditorToolbar, group: 'navigation', when: HasActiveSlide, order: -3 },
		});
	}

	override run(_accessor: ServicesAccessor, target: unknown): void {
		CanvasWorkspace.resolveActionTarget(SlidesWorkspace, target, this.desc.precondition)?.addSlide();
	}
});

registerAction2(class PresentSlidesAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.artifacts.slides.present', title: localize2('sessions.artifacts.slides.present', 'Present'), icon: Lxicon.play,
			precondition: ContextKeyExpr.and(SlidesEditable, SlidesPageContext.HasSlides.isEqualTo(true)),
			menu: { id: Menus.ArtifactEditorToolbar, group: 'navigation', when: SlidesActive, order: 2 },
		});
	}

	override run(_accessor: ServicesAccessor, target: unknown): void {
		CanvasWorkspace.resolveActionTarget(SlidesWorkspace, target, this.desc.precondition)?.present();
	}
});

async function insertVideoLink(workspace: SlidesWorkspace, accessor: ServicesAccessor): Promise<void> {
	const target = workspace.pages.selectedFrame;
	const input = accessor.get(IQuickInputService);
	const valid = (value: string) => value.length <= 2048 && /^https?:\/\//iu.test(value) && isInteractionUrl(value);
	const url = await input.input({
		title: localize('sessions.artifacts.slides.videoLinkPrompt', 'Enter a video URL to open during the presentation.'),
		validateInput: async value => valid(value) ? undefined : localize('sessions.artifacts.slides.invalidUrl', 'Enter an HTTP or HTTPS URL.'),
	});
	if (!url || !valid(url) || !target || workspace.isDisposed || workspace.pages.selectedFrame !== target || !workspace.tools.enabled) return;
	workspace.tools.insertLink(url);
}

async function insertArtifact(workspace: SlidesWorkspace, accessor: ServicesAccessor): Promise<void> {
	const target = workspace.pages.selectedFrame;
	const input = accessor.get(IQuickInputService);
	const copies = accessor.get(ICanvasWorkingCopyService);
	await copies.loadArtifactDocuments();
	if (!target || workspace.isDisposed || workspace.pages.selectedFrame !== target || !workspace.tools.enabled) return;
	const documents = copies.managedDocuments.filter(copy => copy !== workspace.tools.context.workingCopy && copy.model.value.shapes.length);
	using store = new DisposableStore();
	const picker = store.add(input.createQuickPick<{ label: string; index: number; }>());
	picker.items = documents.map((copy, index) => ({ label: copy.name, index }));
	picker.placeholder = picker.ariaLabel = documents.length
		? localize('sessions.artifacts.slides.pickArtifact', 'Insert a snapshot of a canvas artifact')
		: localize('sessions.artifacts.slides.noArtifacts', 'No other canvas artifacts have content yet.');
	const picked = await new Promise<number | undefined>(resolve => {
		store.add(picker.onDidAccept(() => { resolve((picker.selectedItems[0] ?? picker.activeItems[0])?.index); picker.hide(); }));
		store.add(picker.onDidHide(() => resolve(undefined)));
		picker.show();
	});
	if (picked !== undefined && !workspace.isDisposed && workspace.pages.selectedFrame === target) {
		await workspace.tools.insertSnapshot(documents[picked]);
	}
}

function slideSelection(slideId: string, shapes: readonly CanvasShape[]): ChatContextAttachment {
	const selection = shapes.map(shape => {
		const label = layerName(shape).replace(/\s+/gu, ' ').trim() || canvasShapeLabel(shape);
		return { id: shape.id, kind: shape.kind, label: label.replace(/^(.{64}).+$/u, '$1…') };
	});
	const name = selection.length === 1 ? selection[0].label : localize('sessions.artifacts.slides.selectedObjects', '{0} selected objects', selection.length);
	const tooltip = new MarkdownString().appendText(selection.map(item => item.label).join('\n'));
	const content = JSON.stringify({ slideId, selection });
	return { id: generateUuid(), kind: 'slideSelection', iconPath: Lxicon.layers, name, tooltip, resolve: async () => ({ name, content }) };
}

async function askAsh(workspace: SlidesWorkspace, accessor: ServicesAccessor): Promise<void> {
	const { context } = workspace.tools;
	context.finishEditing();
	const { workingCopy, selection } = context;
	const pages = workspace.pages;
	const frame = pages.selectedFrame;
	const selected = flattenCanvasShapes(workingCopy.model.value.shapes).filter(item => selection.ids.has(item.id));
	const objects = selected.length ? selected : frame ? [frame] : [];
	const page = frame && localize('sessions.artifacts.pageNumber', 'Page {0}', pages.frames.indexOf(frame) + 1);
	const document = workingCopy.artifactKind === 'slides' ? {
		kind: workingCopy.artifactKind, documentId: workingCopy.model.value.documentId, resource: workingCopy.resource,
		selection: frame && selected.length ? slideSelection(frame.id, selected) : undefined,
	} : undefined;
	const text = flattenCanvasShapes(objects).map((item, index) => {
		if (item.kind === 'text') return item.text;
		if (selection.ids.has(item.id) && (item.kind === 'rectangle' || item.kind === 'ellipse' || item.kind === 'path')) return describeCanvasShape(item, index);
		return item.name;
	});
	const draft = [workingCopy.name, page, ...text.filter(value => value !== document?.selection?.name)].filter(Boolean).join('\n');
	await appendArtifactToChatDraft(accessor, draft + '\n', () => !workspace.isDisposed && workspace.tools.available && pages.selectedFrame === frame
		&& selected.length === selection.ids.size && selected.every(item => selection.ids.has(item.id)), document);
}

interface SlideAction extends Pick<IAction2Options, 'id' | 'title' | 'icon' | 'toggled' | 'precondition'> {
	run(workspace: SlidesWorkspace, accessor: ServicesAccessor, source: 'menu' | 'shortcut'): unknown;
}

function registerSlideAction(menu: MenuId, order: number, action: SlideAction): void {
	const shortcut = slideToolShortcuts.get(action.id);
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: 'sessions.artifacts.slides.' + action.id, title: action.title, icon: action.icon, toggled: action.toggled,
				precondition: ContextKeyExpr.and(SlidesEditable, action.precondition),
				menu: {
					id: menu, group: menu === Menus.ArtifactContext ? '2_organize' : 'navigation',
					order, when: menu === Menus.ArtifactContext ? ContextKeyExpr.and(HasActiveSlide, SlideObjectContext.Selected.isEqualTo(false)) : action.id === 'ask' ? SlidesActive : HasActiveSlide,
				},
				keybinding: shortcut && {
					primary: Keybinding.single(logicalKey(shortcut[0], { shiftKey: shortcut[1] })),
					when: ContextKeyExpr.has('sessionsDesignCanvasActive'), priority: 1000,
				},
			});
		}

		override run(accessor: ServicesAccessor, source?: unknown) {
			const workspace = CanvasWorkspace.resolveActionTarget(SlidesWorkspace, source, this.desc.precondition, shortcut ? accessor : undefined);
			if (workspace && (action.id === 'ask' ? workspace.tools.available : workspace.tools.enabled)) {
				return action.run(workspace, accessor, source === undefined ? 'shortcut' : 'menu');
			}
		}
	});
}

const toolbar = Menus.ArtifactFloatingToolbar;
registerSlideAction(toolbar, 0, {
	id: 'text', title: localize2('sessions.design.text', 'Text'), icon: Lxicon.text,
	toggled: SlidesToolContext.Tool.isEqualTo(CanvasTool.Text), run: workspace => workspace.tools.activate('text'),
});
MenusRegistry.appendMenuItem(toolbar, {
	when: HasActiveSlide, group: 'navigation', order: 1, submenu: Menus.SlidesMedia,
	title: localize2('sessions.artifacts.whiteboard.insertMedia', 'Insert media'), icon: Lxicon.image,
});
registerSlideAction(toolbar, 2, {
	id: 'table', title: localize2('sessions.artifacts.whiteboard.table', 'Table'), icon: Lxicon.sheets,
	run: workspace => workspace.tools.insertTable(),
});
MenusRegistry.appendMenuItem(toolbar, {
	when: HasActiveSlide, group: 'navigation', order: 3, submenu: Menus.SlidesShapes,
	title: localize2('sessions.design.shapeTools', 'Shape tools'), icon: Lxicon.square, isSplitButton: true,
});
registerSlideAction(toolbar, 4, {
	id: 'ask', title: localize2({ bundle: 'ash.artifacts', key: 'askAsh' }, 'Ask Ash'), icon: Lxicon.chat,
	precondition: SlidesToolContext.CanAsk.isEqualTo(true), run: askAsh,
});

registerSlideAction(Menus.ArtifactContext, 0, {
	id: 'earlier', title: localize2('sessions.artifacts.slides.earlier', 'Move slide earlier'),
	precondition: SlidesPageContext.CanMoveEarlier.isEqualTo(true), run: workspace => workspace.reorder(-1),
});
registerSlideAction(Menus.ArtifactContext, 1, {
	id: 'later', title: localize2('sessions.artifacts.slides.later', 'Move slide later'),
	precondition: SlidesPageContext.CanMoveLater.isEqualTo(true), run: workspace => workspace.reorder(1),
});

const objectSelected = ContextKeyExpr.and(HasActiveSlide, SlideObjectContext.Selected.isEqualTo(true));
const unlocked = SlideObjectContext.Locked.isEqualTo(false);
const locked = SlideObjectContext.Locked.isEqualTo(true);

function registerObjectAction(group: string, order: number, action: {
	id: string;
	title: IAction2Options['title'];
	key?: KeybindingChord;
	when?: IAction2Options['precondition'];
	editable?: boolean;
	destructive?: boolean;
	run(workspace: SlidesWorkspace): unknown;
}): void {
	const paste = action.id === 'paste';
	const command = {
		id: 'sessions.artifacts.slides.object.' + action.id, title: action.title, destructive: action.destructive,
		precondition: ContextKeyExpr.and(SlidesEditable, paste ? HasActiveSlide : objectSelected, action.when, action.editable ? unlocked : undefined),
	};
	registerAction2(class extends Action2 {
		constructor() {
			super({
				...command,
				keybinding: action.key && {
					primary: Keybinding.single(action.key), when: ContextKeyExpr.has('sessionsDesignCanvasActive'), priority: 1100,
				},
			});
		}
		override run(accessor: ServicesAccessor, source?: unknown) {
			const workspace = CanvasWorkspace.resolveActionTarget(SlidesWorkspace, source, this.desc.precondition, accessor);
			if (workspace?.tools.enabled) return action.run(workspace);
		}
	});
	// Keyboard paste also accepts external text. Opening the menu must never request clipboard access.
	MenusRegistry.appendMenuItem(Menus.ArtifactContext, {
		command: paste ? { ...command, precondition: ContextKeyExpr.and(command.precondition, SlideObjectContext.Copied.isEqualTo(true)) } : command,
		group, order, when: ContextKeyExpr.and(objectSelected, action.when),
	});
}

registerObjectAction('1_edit', 0, {
	id: 'cut', title: localize2('sessions.artifacts.slides.cut', 'Cut'), editable: true,
	key: logicalKey('x', { primaryKey: true }), run: workspace => workspace.objects.copy(true),
});
registerObjectAction('1_edit', 1, {
	id: 'copy', title: localize2('sessions.artifacts.slides.copy', 'Copy'),
	key: logicalKey('c', { primaryKey: true }), run: workspace => workspace.objects.copy(false),
});
registerObjectAction('1_edit', 2, {
	id: 'copyLink', title: localize2('sessions.artifacts.slides.copyLink', 'Copy link to slide'),
	key: physicalKey('KeyL', { primaryKey: true, altKey: true }), run: workspace => workspace.objects.copyLink(),
});
registerObjectAction('1_edit', 3, {
	id: 'paste', title: localize2('sessions.artifacts.slides.paste', 'Paste'),
	key: logicalKey('v', { primaryKey: true }), run: workspace => workspace.objects.paste(false),
});
registerObjectAction('1_edit', 4, {
	id: 'replace', title: localize2('sessions.artifacts.slides.pasteReplace', 'Paste to replace'), editable: true,
	run: workspace => workspace.objects.paste(true),
});
registerObjectAction('1_edit', 5, {
	id: 'duplicate', title: localize2('sessions.design.duplicate', 'Duplicate'), editable: true,
	key: logicalKey('d', { primaryKey: true }), run: workspace => workspace.canvasEditor.duplicateSelected(),
});
for (const [id, title, when] of [
	['lock', localize2('sessions.artifacts.slides.lock', 'Lock'), unlocked],
	['unlock', localize2('sessions.artifacts.slides.unlock', 'Unlock'), locked],
] as const) {
	registerObjectAction('1_edit', 6, {
		id, title, when, key: logicalKey('l', { primaryKey: true, shiftKey: true }), run: workspace => workspace.objects.toggleLock(),
	});
}
registerObjectAction('2_properties', 0, {
	id: 'copyProperties', title: localize2('sessions.artifacts.slides.copyProperties', 'Copy properties'),
	key: physicalKey('KeyC', { primaryKey: true, altKey: true }), run: workspace => workspace.objects.copyProperties(),
});
registerObjectAction('2_properties', 1, {
	id: 'pasteProperties', title: localize2('sessions.artifacts.slides.pasteProperties', 'Paste properties'), editable: true,
	when: SlideObjectContext.Properties.isEqualTo(true),
	key: physicalKey('KeyV', { primaryKey: true, altKey: true }), run: workspace => workspace.objects.pasteProperties(),
});
registerObjectAction('3_arrange', 0, {
	id: 'front', title: localize2('sessions.design.bringToFront', 'Bring to front'), editable: true,
	key: physicalKey('BracketRight'), run: workspace => workspace.canvasEditor.reorderSelected('front'),
});
registerObjectAction('3_arrange', 1, {
	id: 'back', title: localize2('sessions.design.sendToBack', 'Send to back'), editable: true,
	key: physicalKey('BracketLeft'), run: workspace => workspace.canvasEditor.reorderSelected('back'),
});
registerObjectAction('3_arrange', 2, {
	id: 'scale', title: localize2('sessions.artifacts.slides.scale', 'Scale…'), editable: true,
	key: logicalKey('k'), run: workspace => workspace.objects.scale(),
});
registerObjectAction('4_delete', 0, {
	id: 'delete', title: localize2('sessions.design.delete', 'Delete'), editable: true, destructive: true,
	key: logicalKey('Backspace'), run: workspace => workspace.canvasEditor.deleteSelected(),
});

registerSlideAction(Menus.SlidesMedia, 0, {
	id: 'image', title: localize2('sessions.design.image', 'Image'), icon: Lxicon.image,
	run: workspace => workspace.tools.insertMedia('image'),
});
registerSlideAction(Menus.SlidesMedia, 1, {
	id: 'video', title: localize2('sessions.artifacts.whiteboard.video', 'Video'), icon: Lxicon.play,
	run: workspace => workspace.tools.insertMedia('video'),
});
registerSlideAction(Menus.SlidesMedia, 2, {
	id: 'videoLink', title: localize2('sessions.artifacts.slides.videoLink', 'Embed a video link'), icon: Lxicon.link,
	run: insertVideoLink,
});
registerSlideAction(Menus.SlidesMedia, 3, {
	id: 'artifact', title: localize2('sessions.artifacts.slides.artifact', 'Artifact'), icon: Lxicon.artifacts,
	run: insertArtifact,
});
registerSlideAction(Menus.SlidesMedia, 4, {
	id: 'fromLibrary', title: localize2('sessions.assets.fromLibrary', 'From library'), icon: Lxicon.library,
	run: workspace => workspace.openAssets(),
});

(Object.keys(slideShapes) as SlideShape[]).forEach((kind, order) => {
	registerSlideAction(Menus.SlidesShapes, order, {
		id: kind, title: slideShapes[kind], toggled: SlidesToolContext.Shape.isEqualTo(kind),
		icon: kind === 'rectangle' ? Lxicon.square : undefined,
		run: (workspace, _accessor, source) => source === 'shortcut' ? workspace.tools.activate(kind) : workspace.tools.insertShape(kind),
	});
});
