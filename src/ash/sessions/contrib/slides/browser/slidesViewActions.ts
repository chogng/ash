import { Keybinding, logicalKey, physicalKey, type KeybindingChord } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenusRegistry, registerAction2, type IAction2Options } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { OPEN_SESSIONS_KEYBOARD_SHORTCUTS_COMMAND_ID } from '../../../common/sessionCommands.js';
import { CanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { type SlidesView, SlidesActive, SlidesViewContext } from './slidesView.js';
import { SlidesWorkspace, HasActiveSlide, SlidesEditable } from './slidesWorkspace.js';

const showPages = ContextKeyExpr.and(HasActiveSlide, SlidesViewContext.ShowThumbnails.isEqualTo(false));

// The overflow menu opens the grid when the inline page picker cannot fit.
registerAction2(class ShowSlidesPagesAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.artifacts.slides.pages', title: localize2('sessions.artifacts.pages', 'Pages'),
			precondition: ContextKeyExpr.and(SlidesEditable, showPages),
			menu: { id: Menus.ArtifactEditorToolbar, group: 'navigation', when: showPages, order: -2 },
		});
	}

	override run(_accessor: ServicesAccessor, target: unknown): void {
		CanvasWorkspace.resolveActionTarget(SlidesWorkspace, target, this.desc.precondition)?.view.setGrid(true);
	}
});

MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, {
	submenu: Menus.SlidesView, title: localize2('sessions.artifacts.slides.view', 'View'),
	group: 'navigation', order: -4, when: HasActiveSlide,
});
MenusRegistry.appendMenuItem(Menus.SlidesView, {
	submenu: Menus.SlidesZoom, title: localize2('sessions.artifacts.slides.zoom', 'Zoom'), group: '3_zoom',
});

interface SlidesViewAction extends Pick<IAction2Options, 'id' | 'title' | 'icon' | 'toggled'> {
	readonly group?: string;
	readonly key?: KeybindingChord;
	readonly secondary?: Keybinding[];
	run(view: SlidesView, accessor: ServicesAccessor): void | Promise<unknown>;
}

const viewActions: SlidesViewAction[] = [
	{
		id: 'one', title: localize2('sessions.artifacts.slides.one', 'One slide'), group: '1_mode',
		toggled: SlidesViewContext.GridView.isEqualTo(false), run: view => view.setGrid(false),
	},
	{
		id: 'grid', title: localize2('sessions.artifacts.slides.grid', 'Grid'), group: '1_mode',
		toggled: SlidesViewContext.GridView.isEqualTo(true), run: view => view.setGrid(true),
	},
	{
		id: 'thumbnails', title: localize2('sessions.artifacts.slides.thumbnails', 'Slide thumbnails'), group: '2_show',
		toggled: SlidesViewContext.ShowThumbnails.isEqualTo(true), run: view => view.toggleThumbnails(),
	},
	{
		id: 'notes', title: localize2('sessions.artifacts.slides.notes', 'Speaker notes'), group: '2_show',
		toggled: SlidesViewContext.ShowNotes.isEqualTo(true), run: view => view.toggleNotes(),
	},
	{
		id: 'rulers', title: localize2('sessions.artifacts.slides.rulers', 'Rulers'), group: '2_show',
		toggled: SlidesViewContext.ShowRulers.isEqualTo(true), run: view => view.toggleRulers(),
	},
	{
		id: 'fit', title: localize2('sessions.artifacts.slides.fit', 'Fit the slide'), group: '4_size',
		key: physicalKey('Digit0', { primaryKey: true }), run: view => view.setZoom(undefined),
	},
	{
		id: 'actual', title: localize2('sessions.artifacts.slides.actual', '100%'), group: '4_size',
		key: physicalKey('Digit0', { shiftKey: true }), run: view => view.setZoom(1),
	},
	{
		id: 'shortcuts', title: localize2('sessions.artifacts.slides.shortcuts', 'Keyboard shortcuts'), group: '5_help',
		key: physicalKey('Slash', { primaryKey: true }),
		run: (_view, accessor) => accessor.get(ICommandService).executeCommand(OPEN_SESSIONS_KEYBOARD_SHORTCUTS_COMMAND_ID),
	},
	{
		id: 'zoomOut', title: localize2('sessions.artifacts.slides.zoomOut', 'Zoom out'), icon: Lxicon.remove,
		key: logicalKey('-', { primaryKey: true }), run: view => view.stepZoom(-1),
	},
	{
		id: 'zoomIn', title: localize2('sessions.artifacts.slides.zoomIn', 'Zoom in'), icon: Lxicon.add,
		key: logicalKey('+', { primaryKey: true }), run: view => view.stepZoom(1),
		secondary: [
			Keybinding.single(logicalKey('+', { primaryKey: true, shiftKey: true })),
			Keybinding.single(logicalKey('=', { primaryKey: true })),
		],
	},
];

viewActions.forEach((action, order) => registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.artifacts.slides.' + action.id, title: action.title, precondition: SlidesActive,
			menu: action.group ? { id: Menus.SlidesView, group: action.group, order } : { id: Menus.SlidesZoom, order },
			icon: action.icon, toggled: action.toggled,
			keybinding: action.key && {
				primary: Keybinding.single(action.key), secondary: action.secondary,
				when: ContextKeyExpr.has('sessionsDesignCanvasActive'), priority: 1000,
			},
		});
	}

	override run(accessor: ServicesAccessor, source?: unknown) {
		const workspace = CanvasWorkspace.resolveActionTarget(SlidesWorkspace, source, this.desc.precondition, action.key ? accessor : undefined);
		if (workspace?.view.enabled) return action.run(workspace.view, accessor);
	}
}));
