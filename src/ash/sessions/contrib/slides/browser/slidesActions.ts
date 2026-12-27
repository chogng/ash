import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, type IAction2Options, type MenuId, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { appendArtifactToChatDraft } from '../../artifact/browser/artifactConversationActions.js';
import { describeCanvasShape } from '../../canvasEditor/browser/canvasShapeDescription.js';
import { ICanvasWorkingCopyService } from '../../canvasEditor/browser/canvasWorkingCopyService.js';
import { CanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import { flattenCanvasShapes } from '../../canvasEditor/common/model/canvasDocument.js';
import { isInteractionUrl } from '../../canvasEditor/common/model/canvasInteractions.js';
import { slideShapes, type SlideShape } from './slideShapes.js';
import { slideToolShortcuts, SlidesToolContext } from './slidesTools.js';
import { SlidesActive } from './slidesView.js';
import { SlidesWorkspace, HasActiveSlide, SlidesEditable, SlidesPageContext } from './slidesWorkspace.js';

registerAction2(class AddSlideAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.artifacts.slides.add', title: localize2('sessions.artifacts.slides.add', 'Add slide'), icon: Lxicon.add,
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

async function askAsh(workspace: SlidesWorkspace, accessor: ServicesAccessor): Promise<void> {
	const { context } = workspace.tools;
	context.finishEditing();
	const { workingCopy, selection } = context;
	const pages = workspace.pages;
	const frame = pages.selectedFrame;
	const selected = flattenCanvasShapes(workingCopy.model.value.shapes).filter(item => selection.ids.has(item.id));
	const objects = selected.length ? selected : frame ? [frame] : [];
	const page = frame && localize('sessions.artifacts.pageNumber', 'Page {0}', pages.frames.indexOf(frame) + 1);
	const text = flattenCanvasShapes(objects).map((item, index) => {
		if (item.kind === 'text') return item.text;
		if (selection.ids.has(item.id) && (item.kind === 'rectangle' || item.kind === 'ellipse' || item.kind === 'path')) return describeCanvasShape(item, index);
		return item.name;
	}).filter(Boolean);
	const draft = [workingCopy.name, page, ...text].filter(Boolean).join('\n');
	await appendArtifactToChatDraft(accessor, draft + '\n', () => !workspace.isDisposed && workspace.tools.available && pages.selectedFrame === frame);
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
					order, when: action.id === 'ask' ? SlidesActive : HasActiveSlide,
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
		run: (workspace, _accessor, source) => source === 'shortcut' ? workspace.tools.activate(kind) : workspace.tools.insertShape(kind),
	});
});
