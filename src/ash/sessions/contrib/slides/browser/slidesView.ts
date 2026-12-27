import { addDisposableListener, getActiveElement, h, svg } from '../../../../base/browser/dom.js';
import { type IMouseWheelEvent, StandardWheelEvent } from '../../../../base/browser/mouseEvent.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { ActionViewItem, type ActionViewItemOptions, ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { MenuActionViewItem, type MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { MouseWheelClassifier } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Keybinding, logicalKey, physicalKey, ResolvedKeybinding } from '../../../../base/common/keybindings.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, MenusRegistry, registerAction2, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { OPEN_SESSIONS_KEYBOARD_SHORTCUTS_COMMAND_ID } from '../../../common/sessionCommands.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import type { CanvasFrameNavigator } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import { ActiveArtifactWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { SlideThumbnails } from './slideThumbnails.js';

export const slidesViewMenu = new MenuId('SlidesView');
const zoomMenu = new MenuId('SlidesZoom');
const prefix = 'sessions.artifacts.slides.';
const active = ActiveArtifactWorkspace.isEqualTo(ArtifactWorkspaceId.Slides);
const grid = new RawContextKey<boolean>('sessions.artifacts.slides.gridView', false);
export const slidesThumbnails = new RawContextKey<boolean>('sessions.artifacts.slides.showThumbnails', true);
const notes = new RawContextKey<boolean>('sessions.artifacts.slides.showNotes', false);
const rulers = new RawContextKey<boolean>('sessions.artifacts.slides.showRulers', false);
const views = new WeakMap<CanvasEditorWidget, SlidesView>();
const scrollThreshold = 24;
const scrollIdleMs = 140;

MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, {
	submenu: slidesViewMenu, title: localize2('sessions.artifacts.slides.view', 'View'),
	group: 'navigation', order: -1, when: active,
});
MenusRegistry.appendMenuItem(slidesViewMenu, {
	submenu: zoomMenu, title: localize2('sessions.artifacts.slides.zoom', 'Zoom'), group: '3_zoom',
});

const viewActions = [
	{ id: 'one', title: localize2('sessions.artifacts.slides.one', 'One slide'), group: '1_mode', toggled: grid.isEqualTo(false) },
	{ id: 'grid', title: localize2('sessions.artifacts.slides.grid', 'Grid'), group: '1_mode', toggled: grid.isEqualTo(true) },
	{ id: 'thumbnails', title: localize2('sessions.artifacts.slides.thumbnails', 'Slide thumbnails'), group: '2_show', toggled: slidesThumbnails.isEqualTo(true) },
	{ id: 'notes', title: localize2('sessions.artifacts.slides.notes', 'Speaker notes'), group: '2_show', toggled: notes.isEqualTo(true) },
	{ id: 'rulers', title: localize2('sessions.artifacts.slides.rulers', 'Rulers'), group: '2_show', toggled: rulers.isEqualTo(true) },
	{ id: 'fit', title: localize2('sessions.artifacts.slides.fit', 'Fit the slide'), group: '4_size', key: physicalKey('Digit0', { primaryKey: true }) },
	{ id: 'actual', title: localize2('sessions.artifacts.slides.actual', '100%'), group: '4_size', key: physicalKey('Digit0', { shiftKey: true }) },
	{ id: 'shortcuts', title: localize2('sessions.artifacts.slides.shortcuts', 'Keyboard shortcuts'), group: '5_help', key: physicalKey('Slash', { primaryKey: true }) },
] as const;

const zoomActions = [
	{ id: 'zoomOut', title: localize2('sessions.artifacts.slides.zoomOut', 'Zoom out'), icon: Lxicon.remove, direction: -1, key: logicalKey('-', { primaryKey: true }) },
	{ id: 'zoomIn', title: localize2('sessions.artifacts.slides.zoomIn', 'Zoom in'), icon: Lxicon.add, direction: 1, key: logicalKey('+', { primaryKey: true }) },
] as const;

[...viewActions, ...zoomActions].forEach((action, order) => registerAction2(class extends Action2 {
	constructor() {
		super({
			id: prefix + action.id, title: action.title, precondition: active,
			menu: 'group' in action ? { id: slidesViewMenu, group: action.group, order } : { id: zoomMenu, order },
			icon: 'icon' in action ? action.icon : undefined,
			toggled: 'toggled' in action ? action.toggled : undefined,
			keybinding: 'key' in action ? {
				primary: Keybinding.single(action.key), when: ContextKeyExpr.has('sessionsDesignCanvasActive'), priority: 1000,
				secondary: action.id === 'zoomIn' ? [
					Keybinding.single(logicalKey('+', { primaryKey: true, shiftKey: true })),
					Keybinding.single(logicalKey('=', { primaryKey: true })),
				] : undefined,
			} : undefined,
		});
	}
	override run(accessor: ServicesAccessor, target?: { view?: SlidesView; }) {
		let view = target?.view;
		if (!view) {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
			const editor = CanvasEditorWidget.getFocused(focused);
			view = editor && views.get(editor);
		}
		if (!view || view.isDisposed || !view.enabled) { return; }
		if ('direction' in action) { return view.stepZoom(action.direction); }
		if (action.id === 'shortcuts') { return accessor.get(ICommandService).executeCommand(OPEN_SESSIONS_KEYBOARD_SHORTCUTS_COMMAND_ID); }
		view.run(action.id);
	}
}));

class ZoomButton extends ButtonActionViewItem {
	constructor(action: IAction, options: ActionViewItemOptions, private readonly binding: ResolvedKeybinding | undefined) {
		super(action, options);
	}

	protected override setupTooltip(): void {
		const { id, label } = this.action;
		const chord = this.binding?.chords[0];
		// The shared equals/plus key accepts either form. Show the zoom symbol.
		const keybinding = id === prefix + 'zoomIn' && this.binding?.chords.length === 1 && chord &&
			!chord.shiftKey && !chord.altKey && (chord.metaKey || chord.ctrlKey) && (chord.key === 'Equal' || chord.key === '=')
			? new ResolvedKeybinding([{ ...chord, label: '+' }], this.binding.operatingSystem)
			: undefined;
		this._register(getHoverDelegate().setupHover({
			target: this.button.element, content: label, commandId: id, keybinding,
			groupId: prefix + 'zoom', allowInMenu: true, gap: 4, appearance: { keybindingPresentation: 'plain' },
		}));
	}
}

class ZoomItem extends ActionViewItem {
	private controls!: ActionBar;

	constructor(private readonly zoom: SubmenuItemAction, private readonly menuOptions: MenuActionViewItemOptions, private readonly view: SlidesView) {
		super(zoom, menuOptions);
	}

	override render(container: HTMLElement): void {
		container.classList.add('ash-slides-zoom', 'has-inline-actions');
		container.append(h(container.ownerDocument, 'span', this.zoom.label));
		const value = h(container.ownerDocument, 'span', { attributes: { 'aria-live': 'polite' } });
		const update = () => { value.textContent = Math.round(this.view.scale * 100) + '%'; };
		// Keep repeated zoom steps independent of the menu runner, which dismisses the popup.
		const controls = this.controls = this._register(new ActionBar(container, {
			ariaLabel: this.zoom.label,
			actions: this.zoom.actions,
			tabNavigation: 'each-action',
			actionViewItemOptions: { iconOnly: true, buttonStyles: this.menuOptions.buttonStyles },
			actionViewItemProvider: (action, options) => new ZoomButton(action, options, this.menuOptions.getKeyBinding?.(action)),
		}));
		controls.context = this.actionContext;
		controls.getItemElement(0)!.after(value);
		this._register(controls.onDidRun(update));
		update();
		this._register(addDisposableListener(controls.domNode, 'keydown', event => {
			if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
		}));
	}

	override focus(): void {
		if (this.controls.domNode.closest('.ash-menu.pointer-navigation')) {
			this.controls.domNode.querySelector<HTMLButtonElement>('button:hover')?.focus();
			return;
		}
		this.controls.focus(true);
	}

	override setTabbable(tabbable: boolean): void { this.controls.setFocusable(tabbable); }
}

/** All view state is per editor. Only the speaker notes belong to the document. */
export class SlidesView extends Disposable {
	private readonly grid;
	private readonly thumbnails;
	private readonly notes;
	private readonly rulers;
	private readonly text: HTMLTextAreaElement;
	private readonly guides: SVGSVGElement;
	private readonly strip: SlideThumbnails;
	private readonly wheelClassifier = new MouseWheelClassifier();
	private lastScrollTime = -Infinity;
	private scrollDistance = 0;
	private thumbnailsChosen = false;
	private lastGuides = '';

	constructor(private readonly editor: CanvasEditorWidget, private readonly pages: CanvasFrameNavigator,
		private readonly contexts: IContextKeyService) {
		super();
		views.set(editor, this);
		this._register(toDisposable(() => views.delete(editor)));
		this.grid = grid.bindTo(contexts);
		this.thumbnails = slidesThumbnails.bindTo(contexts);
		this.notes = notes.bindTo(contexts);
		this.rulers = rulers.bindTo(contexts);
		const owner = editor.domNode.ownerDocument;
		this.strip = this._register(new SlideThumbnails(owner, pages, editor.workingCopy));
		editor.domNode.prepend(this.strip.element);
		this._register(addDisposableListener(this.strip.element, 'click', event => {
			if (this.grid.get() && (event.target as Element).closest('button')) { this.run('one'); editor.focus(); }
		}));
		this.guides = svg(owner, 'svg', { className: 'ash-slide-rulers', attributes: { 'aria-hidden': 'true' } });
		editor.addOverlay(this.guides);
		this._register(editor.onDidChangeView(() => this.drawRulers()));
		this._register(addDisposableListener(pages.previewDomNode, 'wheel', event => {
			if (!pages.isPresenting || event.ctrlKey || event.metaKey) return;
			const wheel = new StandardWheelEvent(event);
			this.scroll(wheel);
			wheel.stop();
		}, { passive: false }));
		const label = localize('sessions.artifacts.slides.notes', 'Speaker notes');
		this.text = h(owner, 'textarea', { className: 'ash-slide-notes', attributes: { 'aria-label': label, placeholder: label } });
		editor.domNode.append(this.text);
		const { model } = editor.workingCopy;
		let group = {};
		this._register(addDisposableListener(this.text, 'blur', () => { group = {}; }));
		this._register(addDisposableListener(this.text, 'input', () => {
			const frame = pages.selectedFrame;
			if (!frame || editor.workingCopy.isBusy) { return; }
			const updated = { ...frame, speakerNotes: this.text.value || undefined };
			model.applyEdit(model.value.shapes.map(shape => shape === frame ? updated : shape), undefined, undefined, group);
		}));
		const sync = () => {
			const value = pages.selectedFrame?.speakerNotes ?? '';
			if (this.text.value !== value) { this.text.value = value; }
			this.text.disabled = editor.workingCopy.isBusy;
		};
		this._register(model.onDidChange(sync));
		this._register(editor.workingCopy.onDidChange(sync));
		this._register(pages.onDidChangeSelection(() => { group = {}; sync(); this.refresh(); }));
		this._register(observeElementSize(editor.domNode, size => {
			// Collapse automatically only until the user chooses a layout.
			if (!size.width || this.thumbnailsChosen || this.thumbnails.get() === (size.width >= 440)) { return; }
			this.thumbnails.set(size.width >= 440);
			this.refresh();
		}));
		sync();
		this.refresh();
	}

	get enabled() { return !this.pages.isPresenting && this.contexts.contextMatchesRules(active); }
	get scale() { return this.editor.pageTransform.scale; }

	scroll(wheel: IMouseWheelEvent): void {
		if (!this.pages.isPresenting && (!this.enabled || this.grid.get())) return;
		const { deltaX, deltaY, browserEvent } = wheel;
		if (wheel.shiftKey || wheel.altKey || Math.abs(deltaY) <= Math.abs(deltaX)) return;

		// Once a continuous gesture starts, even repeated wheel-sized deltas belong to it.
		this.wheelClassifier.acceptStandardWheelEvent(wheel);
		if (browserEvent.deltaMode !== 0 || browserEvent.timeStamp - this.lastScrollTime > scrollIdleMs || this.scrollDistance * deltaY < 0) {
			this.scrollDistance = 0;
		}
		this.lastScrollTime = browserEvent.timeStamp;
		if (!this.scrollDistance && this.wheelClassifier.isPhysicalMouseWheel()) {
			this.pages.move(Math.sign(deltaY));
			return;
		}
		if (Math.abs(this.scrollDistance) >= scrollThreshold) return;
		this.scrollDistance += deltaY;
		if (Math.abs(this.scrollDistance) >= scrollThreshold) this.pages.move(Math.sign(deltaY));
	}

	menuItem(action: IAction, options: MenuActionViewItemOptions) {
		if (action instanceof SubmenuItemAction && action.item.submenu === zoomMenu) { return new ZoomItem(action, options, this); }
		if (action.id === prefix + 'actual') {
			const binding = options.getKeyBinding?.(action) ?? options.keybinding;
			const chord = binding?.chords[0];
			// Use the keycap on the number row instead of the shifted punctuation.
			if (binding?.chords.length === 1 && chord?.key === 'Digit0' && chord.shiftKey) {
				const keybinding = new ResolvedKeybinding([{ ...chord, label: '0' }], binding.operatingSystem);
				return new MenuActionViewItem(action, { ...options, getKeyBinding: () => keybinding });
			}
		}
		return undefined;
	}

	run(id: typeof viewActions[number]['id']): void {
		switch (id) {
			case 'one': case 'grid': this.grid.set(id === 'grid'); break;
			case 'thumbnails':
				this.thumbnailsChosen = true;
				this.thumbnails.set(!this.thumbnails.get());
				this.grid.set(false);
				break;
			case 'rulers': this.rulers.set(!this.rulers.get()); this.grid.set(false); break;
			case 'notes': this.notes.set(!this.notes.get()); this.grid.set(false); break;
			case 'actual': this.grid.set(false); this.editor.setPageZoom(1); break;
			case 'fit': this.grid.set(false); this.editor.setPageZoom(undefined); break;
		}
		this.refresh();
	}

	stepZoom(direction: number): void {
		const next = Math.round(this.scale * 100) + direction * 10;
		this.grid.set(false);
		this.refresh();
		this.editor.setPageZoom(next / 100);
	}

	private refresh(): void {
		const showGrid = !!this.grid.get() && !!this.pages.selectedId;
		const showStrip = !!this.thumbnails.get();
		this.strip.grid = showGrid;
		this.editor.domNode.classList.toggle('ash-slides-grid', showGrid);
		this.editor.domNode.classList.toggle('ash-slides-no-strip', !showStrip);
		this.text.hidden = !this.notes.get() || showGrid || !this.pages.selectedId;
		this.drawRulers();
	}

	private drawRulers(): void {
		const frame = this.pages.selectedFrame;
		const { scale, x, y, dx, dy } = this.editor.pageTransform;
		const style = this.guides.parentElement?.style;
		style?.setProperty('--ash-slide-dx', dx + 'px');
		style?.setProperty('--ash-slide-dy', dy + 'px');
		const key = frame && this.rulers.get() ? [scale, x, y, frame.width, frame.height].join(',') : '';
		if (key === this.lastGuides) { return; }
		this.lastGuides = key;
		this.guides.replaceChildren();
		if (!key || !frame) { return; }
		const owner = this.guides.ownerDocument;
		const unit = Math.pow(10, Math.floor(Math.log10(50 / scale)));
		const step = unit * (unit * scale >= 50 ? 1 : unit * scale >= 25 ? 2 : unit * scale >= 10 ? 5 : 10);
		for (const vertical of [false, true]) {
			const length = vertical ? frame.height : frame.width;
			const offset = vertical ? y : x;
			const group = svg(owner, 'g');
			const interval = step / 5;
			const start = Math.max(0, Math.ceil(-offset / scale / interval));
			const end = Math.min(length, ((vertical ? this.guides.clientHeight : this.guides.clientWidth) - offset) / scale);
			for (let i = start; i * interval <= end; i++) {
				const pos = offset + i * interval * scale;
				const major = i % 5 === 0;
				group.append(svg(owner, 'path', { attributes: { d: vertical ? `M0 ${pos}h${major ? 12 : 5}` : `M${pos} 0v${major ? 12 : 5}`, stroke: 'currentColor' } }));
				if (major) {
					const text = svg(owner, 'text', { attributes: { x: String(pos + 3), y: '12', fill: 'currentColor', transform: vertical ? `translate(20 0) rotate(90)` : '' } });
					text.textContent = String(i * interval);
					group.append(text);
				}
			}
			this.guides.append(group);
		}
	}
}
