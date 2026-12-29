import { addDisposableListener } from '../../../../base/browser/dom.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import type { ColorPicker } from '../../../../base/browser/ui/colorPicker/colorPicker.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { Color } from '../../../../base/common/color.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { FloatingToolbar, type IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { ToolBarMenu, type IToolBarAction } from '../../../../platform/actions/browser/toolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { artifactDropdownProvider } from '../../artifact/browser/widget/artifactContextMenu.js';
import type { CanvasEditorContributionContext, ICanvasTextContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { createCanvasColorPicker } from '../../canvasEditor/browser/widget/canvasColorPicker.js';
import { canvasSelectionStyles, canvasTextSegments, hasCanvasTextFormat, isCanvasTextLink, styleCanvasTextLayer, type CanvasTextShape, type CanvasTextStyle, type CanvasTextToggle } from '../../canvasEditor/common/model/canvasText.js';

const presets = [
	{ label: localize('sessions.artifacts.slides.layoutTitle', 'Title'), fontSize: 84, fontWeight: 700 },
	{ label: localize('sessions.design.preset.heading', 'Heading'), fontSize: 44, fontWeight: 700 },
	{ label: localize('sessions.artifacts.slides.textBody', 'Body'), fontSize: 30, fontWeight: 400 },
	{ label: localize('sessions.artifacts.slides.textCaption', 'Caption'), fontSize: 16, fontWeight: 400 },
];
const alignments = [
	['left', localize('sessions.design.textLeft', 'Left'), Lxicon.alignLeft],
	['center', localize('sessions.design.textCenter', 'Center'), Lxicon.alignCenter],
	['right', localize('sessions.design.textRight', 'Right'), Lxicon.alignRight],
	['justify', localize('sessions.design.textJustify', 'Justify'), Lxicon.menuLarge],
] as const;
const colorLabel = localize('sessions.design.textColor', 'Text color');

class TextStyleMenu extends ToolBarMenu {
	constructor(readonly name: string, readonly size: string | undefined, actions: readonly IAction[]) {
		super('slides.text.style', size ? name + ' ' + size : name, actions, undefined);
	}
}

class TextColorItem extends ActionViewItem {
	constructor(action: IAction, private readonly picker: ColorPicker) { super(action); }
	override render(container: HTMLElement): void { container.append(this.picker.domNode); }
	override setTabbable(tabbable: boolean): void { this.picker.domNode.querySelector('button')!.tabIndex = tabbable ? 0 : -1; }
	override focus(): void { this.picker.focus(); }
}

export class SlideTextToolbar extends Disposable {
	readonly toolbar: FloatingToolbar;
	private readonly picker: ColorPicker;
	private id: string | undefined;
	private lastState = '';

	constructor(
		private readonly context: CanvasEditorContributionContext,
		private readonly text: ICanvasTextContribution,
		fitArea: HTMLElement,
		private readonly trailing: readonly IAction[],
		@IInstantiationService instantiation: IInstantiationService,
		@IContextMenuService menus: IContextMenuService,
		@IQuickInputService private readonly input: IQuickInputService,
	) {
		super();
		const provider = artifactDropdownProvider(menus);
		this.picker = this._register(createCanvasColorPicker(instantiation, context.ownerDocument, {
			color: colorLabel, value: colorLabel, opacity: localize('sessions.design.fillOpacity', 'Fill opacity (%)'),
		}));
		this._register(this.picker.onDidCommitColor(color => this.format({ fill: Color.Format.CSS.formatHexA(color, true) })));
		const options: IFloatingToolbarOptions = {
			ariaLabel: localize('sessions.artifacts.slides.textToolbar', 'Text formatting'),
			compact: true, horizontalInset: 8, contextMenuProvider: provider,
			getActionClassName: action => {
				if (action instanceof TextStyleMenu) return 'ash-slide-text-style';
				if (action.id === 'slides.text.align') return 'ash-slide-text-alignment';
				if (action.id === 'slides.text.bullet' || action.id === 'slides.text.number') return 'ash-slide-text-list';
				return undefined;
			},
			responsiveBehavior: { overflowsLast: action => action.id === 'slides.text.style' || action.id === 'slides.text.color' },
			actionViewItemProvider: (action, options) => {
				if (action.id === 'slides.text.color') return new TextColorItem(action, this.picker);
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
			},
		};
		this.toolbar = this._register(instantiation.createInstance(FloatingToolbar, fitArea, options));
		const bar = this.toolbar.element;
		bar.classList.add('ash-slide-selection-toolbar', 'ash-slide-text-toolbar');
		// Keep the editable range intact when a pointer activates a formatting button.
		this._register(addDisposableListener(bar, 'mousedown', event => event.preventDefault()));
		this._register(addDisposableListener(bar, 'keydown', event => {
			if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); this.focus(); }
		}));
		this._register(text.onDidChangeSelection(() => this.refresh()));
	}

	update(id: string | undefined): void {
		if (this.id !== id) {
			this.toolbar.actions.hideDropdown();
			this.picker.cancel();
			this.id = id;
		}
		this.refresh();
	}

	private get shape(): CanvasTextShape | undefined {
		const { selection, workingCopy, commands } = this.context;
		return this.id && !this.isDisposed && selection.ids.size === 1 && selection.ids.has(this.id) && !workingCopy.isBusy && this.context.getInteraction() === 'edit'
			? commands.text.get(this.id) : undefined;
	}

	private focus(): void {
		if (this.text.editingId) this.text.focus();
		else this.context.focusCanvas();
	}

	private format(style: CanvasTextStyle): void {
		const shape = this.shape;
		if (!shape) return;
		if (this.text.editingId === shape.id) this.text.format(style);
		else this.context.commands.updateShape(styleCanvasTextLayer(shape, style));
		this.focus();
	}

	private toggle(format: CanvasTextToggle): void {
		const shape = this.shape;
		if (!shape) return;
		if (this.text.editingId === shape.id) this.text.toggleFormat(format);
		else {
			this.context.commands.text.toggle(shape.id, 0, shape.text.length, format);
			this.focus();
		}
	}

	private refresh(): void {
		const shape = this.shape;
		if (!shape) return;
		const styles = canvasSelectionStyles(shape, this.text.range, this.text.typingStyle);
		const first = styles[0];
		const size = styles.every(style => style.fontSize === first.fontSize) ? first.fontSize : undefined;
		const list = styles.every(style => (style.listType ?? 'none') === (first.listType ?? 'none')) ? first.listType ?? 'none' : undefined;
		const align = styles.every(style => (style.textAlign ?? 'left') === (first.textAlign ?? 'left')) ? first.textAlign ?? 'left' : undefined;
		const active = (format: CanvasTextToggle) => styles.every(style => hasCanvasTextFormat(style, format));
		const checked = { bold: active('bold'), italic: active('italic'), underline: active('underline'), strikethrough: active('strikethrough') };
		const linked = styles.some(style => !!style.textLink);
		this.picker.setColor(Color.Format.CSS.parseHex(first.fill ?? shape.fill)!, shape.id);
		const state = JSON.stringify([size, list, align, linked, checked]);
		if (state === this.lastState) return;
		this.lastState = state;

		const action = (id: string, label: string, run: IAction['run'], icon?: IAction['icon'], checked?: boolean): IAction => ({
			id: 'slides.text.' + id, label, tooltip: label, enabled: true, icon, checked, run,
		});
		const toggle = (key: CanvasTextToggle, label: string) => action(key, label, () => this.toggle(key), Lxicon[key], checked[key]);
		const preset = presets.find(item => item.fontSize === size) ?? presets[2];
		const style = new TextStyleMenu(size === undefined ? localize('sessions.design.textMixed', 'Mixed') : preset.label, size === undefined ? undefined : String(Number(size.toFixed(2))), [
			...presets.map(item => action('preset.' + item.fontSize, item.label, () => this.format({ fontSize: item.fontSize, fontWeight: item.fontWeight }), undefined, size === item.fontSize)),
			new Separator(),
			new ToolBarMenu('slides.text.size', localize('sessions.design.fontSize', 'Font size'), [
				...[12, 16, 20, 24, 26, 28, 30, 32, 36, 44, 48, 64, 84, 96].map(fontSize => action('size.' + fontSize, String(fontSize), () => this.format({ fontSize }), undefined, size === fontSize)),
				new Separator(), action('size.custom', localize('sessions.artifacts.slides.customSize', 'Custom size…'), () => this.customSize(size)),
			], Lxicon.fontSize),
		]);
		const underline = toggle('underline', localize({ bundle: 'ash.artifacts', key: 'underline' }, 'Underline'));
		const decorations: IToolBarAction = {
			...underline, dropdown: {
				label: localize('sessions.design.textDecoration', 'Decoration'), actions: [
					underline, toggle('strikethrough', localize({ bundle: 'ash.artifacts', key: 'strikethrough' }, 'Strikethrough')),
				]
			},
		};
		const bullets = action('bullet', localize({ bundle: 'ash.docs', key: 'bulletedList' }, 'Bulleted list'), () => this.format({ listType: list === 'bullet' ? 'none' : 'bullet' }), Lxicon.listUnordered, list === 'bullet');
		const numbers = action('number', localize({ bundle: 'ash.docs', key: 'numberedList' }, 'Numbered list'), () => this.format({ listType: list === 'number' ? 'none' : 'number' }), Lxicon.listOrdered, list === 'number');
		const lists: IToolBarAction = {
			...(list === 'number' ? numbers : bullets), dropdown: { label: localize({ bundle: 'ash.docs', key: 'lists' }, 'Lists'), actions: [bullets, numbers] },
		};
		const alignment = new ToolBarMenu('slides.text.align', localize('sessions.design.textAlign', 'Text alignment'),
			alignments.map(([textAlign, label, icon]) => action(textAlign, label, () => this.format({ textAlign }), icon, align === textAlign)),
			alignments.find(([value]) => value === align)?.[2] ?? Lxicon.alignLeft);

		this.toolbar.setActions([
			style, toggle('bold', localize({ bundle: 'ash.artifacts', key: 'bold' }, 'Bold')),
			toggle('italic', localize({ bundle: 'ash.artifacts', key: 'italic' }, 'Italic')), decorations,
			action('color', colorLabel, () => this.customColor()), new Separator(), lists, alignment,
			action('link', linked ? localize('sessions.artifacts.slides.editLink', 'Edit link') : localize({ bundle: 'ash.docs', key: 'insertLink' }, 'Insert link'), () => this.link(), Lxicon.link, linked),
			new Separator(), ...this.trailing,
		]);
	}

	private async prompt(title: string, value: string, validate: (value: string) => boolean, message: string): Promise<string | undefined> {
		const shape = this.shape, range = this.text.range;
		if (!shape) return;
		const result = (await this.input.input({ title, value, validateInput: async text => validate(text.trim()) ? undefined : message }))?.trim();
		if (this.shape !== shape || range?.start !== this.text.range?.start || range?.end !== this.text.range?.end) return;
		this.focus();
		return result !== undefined && validate(result) ? result : undefined;
	}

	private async customSize(size: number | undefined): Promise<void> {
		const result = await this.prompt(localize('sessions.design.fontSize', 'Font size'), String(size ?? ''),
			value => Number.isFinite(Number(value)) && Number(value) > 0, localize('sessions.artifacts.slides.invalidSize', 'Enter a positive font size.'));
		if (result) this.format({ fontSize: Number(result) });
	}

	private async customColor(): Promise<void> {
		const result = await this.prompt(colorLabel, Color.Format.CSS.formatHexA(this.picker.color, true),
			value => /^#[\da-f]{6}(?:[\da-f]{2})?$/iu.test(value), localize('sessions.artifacts.slides.invalidColor', 'Enter a color as #RRGGBB or #RRGGBBAA.'));
		if (result) this.format({ fill: result });
	}

	private async link(): Promise<void> {
		const shape = this.shape;
		if (!shape) return;
		let { start, end } = this.text.range ?? { start: 0, end: shape.text.length };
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
		const previous = runs.every(run => run.style.textLink === runs[0].style.textLink) ? runs[0]?.style.textLink : undefined;
		const result = await this.prompt(linked ? localize('sessions.artifacts.slides.linkPrompt', 'Edit link or clear the URL to remove it.') : localize({ bundle: 'ash.docs', key: 'insertLink' }, 'Insert link'),
			previous ?? '', value => linked && !value || isCanvasTextLink(value), localize('sessions.artifacts.slides.invalidUrl', 'Enter an HTTP or HTTPS URL.'));
		if (result === undefined) return;
		if (start !== end) this.context.commands.text.format(shape.id, start, end, { textLink: result || undefined });
		else {
			if (!this.text.editingId) this.text.edit(shape.id);
			this.text.insertText(result, { textLink: result });
		}
		this.focus();
	}
}
