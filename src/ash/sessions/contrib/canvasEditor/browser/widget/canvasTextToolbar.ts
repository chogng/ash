import { isCanvasColor } from '../../common/model/canvasPaint.js';
import { addDisposableListener } from '../../../../../base/browser/dom.js';
import type { ColorPicker } from '../../../../../base/browser/ui/colorPicker/colorPicker.js';
import { DropdownMenuActionViewItem } from '../../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { Separator, type IAction } from '../../../../../base/common/actions.js';
import { Color } from '../../../../../base/common/color.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { ToolBarMenu } from '../../../../../platform/actions/browser/toolbar.js';
import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { textAlignment, textLinked, textList, updateTextMarks } from '../../../artifact/browser/artifactTextActions.js';
import { textToolbarOptions } from '../../../artifact/browser/artifactToolbarActions.js';
import { artifactDropdownProvider } from '../../../artifact/browser/artifactContextMenu.js';
import type { ICanvasEditor, ICanvasEditorContribution } from '../canvasEditorBrowser.js';
import { canvasTextSegments, hasCanvasTextFormat, type CanvasTextShape, type CanvasTextStyle, type CanvasTextToggle } from '../../common/model/canvasText.js';
import { CanvasTool } from '../../common/canvasKinds.js';
import type { ShapeEntry } from '../../common/model/canvasShapes.js';
import { getCanvasResourceCatalog, type CanvasResources } from '../../common/model/canvasResources.js';
import { getCanvasDocumentOptions } from '../canvasDocumentOptions.js';
import { CanvasColorItem, CanvasSelectionToolbar } from './canvasSelectionToolbar.js';
import { createCanvasColorPicker } from '../properties/canvasPropertyFields.js';

export const canvasTextSelection = new RawContextKey<boolean>('sessions.canvas.textSelection', false);
export const canvasSingleLink = new RawContextKey<boolean>('sessions.canvas.singleLink', false);
export const canvasTextRange = new RawContextKey<boolean>('sessions.canvas.textRange', false);
export const canvasTextKind = new RawContextKey<string>('sessions.canvas.textKind', '');
export const canvasLabelEditing = new RawContextKey<boolean>('sessions.canvas.labelEditing', false);
const colorLabel = localize('sessions.design.textColor', 'Text color');

class TextStyleMenu extends ToolBarMenu {
	constructor(readonly name: string, readonly size: string | undefined, actions: readonly IAction[]) {
		super('sessions.design.text.style', size ? name + ' ' + size : name, actions, undefined);
	}
}

/** One selection per canvas. Allocate controls on the first editable text selection. */
export class CanvasTextToolbar extends Disposable implements ICanvasEditorContribution {
	private toolbar?: CanvasSelectionToolbar;
	private picker!: ColorPicker;
	private selected?: ShapeEntry;
	private styleMenu?: TextStyleMenu;
	private size?: number;
	private styleId?: string;
	private resources?: CanvasResources;
	private singleLink?: string;

	constructor(
		readonly context: ICanvasEditor,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this._register(context.text.onDidChangeSelection(() => this.refresh()));
	}

	private createToolbar(): CanvasSelectionToolbar {
		const { context, instantiation } = this;
		const provider = artifactDropdownProvider(instantiation.get(IContextMenuService));
		this.picker = this._register(createCanvasColorPicker(instantiation, context.ownerDocument, {
			swatchOnly: true, color: colorLabel, value: colorLabel, opacity: localize('sessions.design.fillOpacity', 'Fill opacity (%)'),
		}));
		this._register(this.picker.onDidCommitColor(color => this.format({ fill: Color.Format.CSS.formatHexA(color, true) })));
		const toolbar = this._register(instantiation.createInstance(CanvasSelectionToolbar, context, {
			menuId: Menus.CanvasTextToolbar, className: 'ash-canvas-text-toolbar', gap: 8, restoreFocus: () => this.restoreFocus(),
			ariaLabel: localize('sessions.artifacts.canvas.textToolbar', 'Text formatting'),
			...textToolbarOptions(provider, this, menu => {
				if (menu === Menus.ArtifactTextStyle) return this.styleMenu;
				if (menu === Menus.ArtifactTextColor) return {
					id: 'sessions.design.text.color', label: colorLabel, tooltip: colorLabel, enabled: true, run: () => this.customColor(),
				};
				return undefined;
			}, (action, options) => {
				if (action.id === 'sessions.design.text.color') return new CanvasColorItem(action, this.picker);
				if (action instanceof TextStyleMenu) {
					const { name, size, label } = action;
					return new class extends DropdownMenuActionViewItem {
						override render(container: HTMLElement): void {
							super.render(container);
							this.setLabel(name, label, size);
						}
					}(action, action.actions, provider, { ...options, iconOnly: false, indicator: 'visible', compactIndicator: true });
				}
				return undefined;
			}),
		}));
		// Keep the editable range intact when a pointer activates a formatting button.
		this._register(addDisposableListener(toolbar.element, 'mousedown', event => event.preventDefault()));
		return toolbar;
	}

	afterRender(_scale: number, _shapes: readonly ShapeEntry['shape'][], entries: readonly ShapeEntry[]): void {
		const { selection, commands, workingCopy } = this.context;
		const tool = this.context.currentTool;
		const entry = selection.ids.size === 1 && selection.singleShape?.kind === 'text' && !workingCopy.isBusy && this.context.interaction === 'edit'
			? entries.find(item => selection.ids.has(item.shape.id)) : undefined;
		if (!entry || entry.shape.kind !== 'text' || entry.shape.locked || entry.shape.visible === false ||
			(tool !== CanvasTool.Select && tool !== CanvasTool.Text && this.context.text.editingId !== entry.shape.id) ||
			selection.editingVector || selection.editingGradient || selection.editingBlur ||
			commands.components.isInstanceChild(entry.shape.id) || !this.context.getSelectionArea() ||
			entry.ancestors.length && entries.some(item => entry.ancestors.includes(item.shape.id) && (item.shape.locked || item.shape.visible === false))) {
			this.hide();
			return;
		}
		if (this.selected && this.selected.shape.id !== entry.shape.id) this.hide();
		this.selected = entry;
		this.toolbar ??= this.createToolbar();
		this.refresh();
		this.toolbar.show(entry.world);
	}

	setVisible(visible: boolean): void {
		if (!visible) this.hide();
	}

	updateSelection(): void {
		// Playback owns its own surface and can bypass canvas rendering.
		if (this.selected && this.context.interaction !== 'edit') this.hide();
	}

	private hide(): void {
		if (!this.selected) return;
		this.selected = undefined;
		this.toolbar?.hide();
		this.picker.cancel();
		this.context.contextKeys.setContext(canvasTextSelection.key, false);
	}

	get shape(): CanvasTextShape | undefined {
		const { selection, workingCopy, commands } = this.context;
		const id = this.selected?.shape.id;
		if (!id || this.isDisposed || selection.ids.size !== 1 || !selection.ids.has(id) || workingCopy.isBusy ||
			this.context.interaction !== 'edit' || !this.context.getSelectionArea()) return undefined;
		const shape = commands.getTextShape(id);
		return shape && !shape.locked && shape.visible !== false ? shape : undefined;
	}

	get linkHref(): string | undefined { return this.selected ? this.singleLink : undefined; }

	get commentAnchor(): HTMLElement | undefined { return this.selected ? this.toolbar?.element : undefined; }

	private restoreFocus(): void {
		if (this.context.text.editingId) this.context.text.focus();
		else this.context.focus();
	}

	format(style: CanvasTextStyle): void {
		const shape = this.shape;
		if (!shape) return;
		this.context.text.format(shape, style);
		this.restoreFocus();
	}

	toggle(format: CanvasTextToggle): void {
		const shape = this.shape;
		if (!shape) return;
		this.context.text.toggleFormat(format, shape);
		if (!this.context.text.editingId) this.context.focus();
	}

	private refresh(): void {
		if (!this.selected || !this.toolbar) return;
		const shape = this.shape;
		if (!shape) return;
		const scope = this.context.contextKeys;
		const editing = this.context.text.editingId === shape.id;
		const { range, styles, styleId } = this.context.text.getFormatting(shape);
		const first = styles[0];
		const size = styles.every(style => style.fontSize === first.fontSize) ? first.fontSize : undefined;
		const list = first.listType ?? 'none';
		const align = first.textAlign ?? 'left';
		const color = Color.Format.CSS.parseHex(first.fill ?? shape.fill);
		if (color) this.picker.setColor(color, shape.id);
		const resources = getCanvasDocumentOptions(this.context.workingCopy.kind)?.textStyles ? this.context.workingCopy.model.value.resources : undefined;
		const changed = !this.styleMenu || size !== this.size || this.resources !== resources || this.styleId !== styleId;
		if (changed) {
			this.size = size;
			this.resources = resources;
			this.styleId = styleId;
			this.styleMenu = this.createStyleMenu(size);
		}
		this.singleLink = first.textLink && styles.every(style => style.textLink === first.textLink) ? first.textLink : undefined;
		scope.bufferChangeEvents(() => {
			scope.setContext(canvasTextSelection.key, true);
			scope.setContext(canvasTextKind.key, this.context.workingCopy.kind);
			scope.setContext(canvasLabelEditing.key, editing && !!this.context.text.returnTo);
			updateTextMarks(scope, mark => styles.every(style => hasCanvasTextFormat(style, mark)));
			scope.setContext(textList.key, styles.every(style => (style.listType ?? 'none') === list) ? list : '');
			scope.setContext(textAlignment.key, styles.every(style => (style.textAlign ?? 'left') === align) ? align : '');
			scope.setContext(textLinked.key, styles.some(style => !!style.textLink));
			scope.setContext(canvasSingleLink.key, !!this.singleLink);
			scope.setContext(canvasTextRange.key, !!range && range.start < range.end);
		});
		if (changed) this.toolbar.actions.refresh();
	}

	private createStyleMenu(size: number | undefined): TextStyleMenu {
		const action = (id: string, label: string, run: IAction['run'], icon?: IAction['icon'], checked?: boolean): IAction => ({
			id: 'sessions.design.text.' + id, label, tooltip: label, enabled: true, icon, checked, run,
		});
		const presets = this.context.workingCopy.pageViewOptions?.textPresets ?? [];
		const preset = presets.find(item => item.fontSize === size) ?? presets.find(item => item.fontWeight === 400);
		const linked = this.resources ? getCanvasResourceCatalog(this.resources, true).styles.filter(style => style.kind === 'text') : [];
		const active = linked.find(style => style.id === this.styleId);
		const label = size === undefined ? localize('sessions.design.textMixed', 'Mixed')
			: active?.name ?? preset?.label ?? localize('sessions.design.fontSize', 'Font size');
		const sizes = [8, 10, 12, 14, 16, 18, 20, 24, 26, 28, 30, 32, 36, 44, 48, 64, 84, 96]
			.map(fontSize => action('size.' + fontSize, String(fontSize), () => this.format({ fontSize }), undefined, size === fontSize));
		sizes.push(new Separator(), action('size.custom', localize('sessions.artifacts.canvas.customSize', 'Custom size…'), () => this.customSize(size)));
		const choices = [
			...presets.map(item => action('preset.' + item.fontSize, item.label, () => this.format({ fontSize: item.fontSize, fontWeight: item.fontWeight }), undefined, size === item.fontSize)),
			...linked.map(style => action('style.' + style.id, style.name, () => {
				const shape = this.shape;
				if (!shape) return;
				this.context.text.applyStyle(shape, style.id);
				this.restoreFocus();
			}, undefined, style === active)),
		];
		return new TextStyleMenu(label, size === undefined ? undefined : String(Number(size.toFixed(2))), choices.length
			? [...choices, new Separator(), new ToolBarMenu('sessions.design.text.size', localize('sessions.design.fontSize', 'Font size'), sizes, Lxicon.fontSize)]
			: sizes);
	}

	private async prompt(title: string, value: string, validate: (value: string) => boolean, message: string): Promise<string | undefined> {
		const shape = this.shape, range = this.context.text.range;
		if (!shape) return;
		const result = (await this.instantiation.get(IQuickInputService).input({ title, value, validateInput: async text => validate(text.trim()) ? undefined : message }))?.trim();
		if (this.shape !== shape || range?.start !== this.context.text.range?.start || range?.end !== this.context.text.range?.end) return;
		this.restoreFocus();
		return result !== undefined && validate(result) ? result : undefined;
	}

	private async customSize(size: number | undefined): Promise<void> {
		const result = await this.prompt(localize('sessions.design.fontSize', 'Font size'), String(size ?? ''),
			value => Number.isFinite(Number(value)) && Number(value) > 0, localize('sessions.artifacts.canvas.invalidSize', 'Enter a positive font size.'));
		if (result) this.format({ fontSize: Number(result) });
	}

	private async customColor(): Promise<void> {
		const result = await this.prompt(colorLabel, Color.Format.CSS.formatHexA(this.picker.color, true),
			isCanvasColor, localize('sessions.artifacts.canvas.invalidColor', 'Enter a color as #RRGGBB or #RRGGBBAA.'));
		if (result) this.format({ fill: result });
	}

	private linkSelection(shape: CanvasTextShape) {
		let { start, end } = this.context.text.range ?? { start: 0, end: shape.text.length };
		// At a caret, edit the entire link even when it spans several differently styled runs.
		if (start === end) {
			const runs = canvasTextSegments(shape);
			const index = runs.findIndex(run => run.start <= Math.max(0, start - 1) && run.end >= start);
			const url = runs[index]?.style.textLink;
			if (url) {
				for (let i = index; runs[i]?.style.textLink === url; i--) start = runs[i].start;
				for (let i = index; runs[i]?.style.textLink === url; i++) end = runs[i].end;
			}
		}
		const runs = canvasTextSegments(shape, start, end);
		const linked = runs.some(run => run.style.textLink);
		const url = runs.every(run => run.style.textLink === runs[0].style.textLink) ? runs[0]?.style.textLink : undefined;
		return { start, end, linked, url };
	}

	get selectedLink() {
		const shape = this.shape;
		if (!shape) return;
		const { start, end, linked, url } = this.linkSelection(shape);
		return {
			href: url, linked, anchor: this.toolbar?.element,
			focus: () => this.restoreFocus(),
			setLink: (href: string | undefined, label?: string) => {
				if (start !== end) this.context.commands.formatText(shape.id, start, end, { textLink: href });
				else if (href) {
					if (!this.context.text.editingId) this.context.text.edit(shape.id);
					this.context.text.insertText(label ?? href, { textLink: href });
				}
			},
		};
	}
}
