import { ArtifactExportSection } from '../../../artifact/browser/artifactExportSection.js';
import { canvasExportSource } from '../controller/canvasFileActions.js';
import { ArtifactLinkProperties } from '../../../artifact/browser/artifactProperties.js';
import { canvasLinkTargets } from '../canvasFrameNavigator.js';
import { canvasTextSelection, CanvasTextToolbar } from '../widget/canvasTextToolbar.js';
import { canvasObjectLink } from '../../../canvas/common/model/canvasInteractions.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import type { CanvasEditorWidget } from '../widget/canvasEditorWidget.js';
import { canvasCanLink } from '../widget/canvasObjectContext.js';
import { canvasFillTarget, getCanvasDocumentOptions } from '../canvasDocumentOptions.js';
import { canvasAlignmentOptions, canvasLayerOrderOptions } from '../canvasEditorActions.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { EffectPropertiesWidget } from './effectPropertiesWidget.js';
import { PaintPropertiesWidget } from './paintPropertiesWidget.js';
import { canvasPaints, withCanvasPaintColor } from '../../../canvas/common/model/canvasPaint.js';
import { VectorPropertiesWidget } from './vectorPropertiesWidget.js';
import { canvasShapeLabel, canvasShapeNames } from '../../../canvas/common/model/canvasShapes.js';
import { bindPropertyFields, propertyFieldGroup, propertyInput, propertyRow, createCanvasColorPicker } from './canvasPropertyFields.js';
import { TextPropertiesWidget } from './textPropertiesWidget.js';
import './canvasPropertiesWidget.css';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { Switch } from '../../../../../base/browser/ui/toggle/toggle.js';
import { Color } from '../../../../../base/common/color.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { CanvasAutoLayout, CanvasGrid, CanvasGridTrack, CanvasShape } from '../../../canvas/common/model/canvasDocument.js';
import { canvasGridLayout } from '../../../canvas/common/model/layout.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ColorPicker } from '../../../../../base/browser/ui/colorPicker/colorPicker.js';

type Arrangement = 'hasIndependent' | 'align' | 'distribute' | 'layout';
type GeometryField = 'x' | 'y' | 'width' | 'height' | 'rotation';

/** Owns geometry, text and path-property controls; edits use the shared document history. */
export class CanvasPropertiesWidget extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly headingDomNode: HTMLElement;
	private readonly vectorProperties?: VectorPropertiesWidget;
	private readonly nameInput: InputBox;
	private readonly arrangementProperties: HTMLElement;
	private readonly arrangementButtons: { button: Button; enabled: Arrangement; }[] = [];
	private readonly updates: (() => void)[] = [];
	public readonly page: HTMLElement;
	public readonly shapeSections: HTMLElement[] = [];
	private readonly pageColor: ColorPicker;
	private pageColorPreview: string | undefined;
	private currentPage?: CanvasShape;
	private readonly positionSection: HTMLDetailsElement;
	private readonly layoutSection: HTMLDetailsElement;
	private readonly geometryInputs = new Map<GeometryField, { readonly input: HTMLInputElement; readonly box?: InputBox; }>();
	private readonly appearanceProperties: HTMLElement;
	private readonly paints: PaintPropertiesWidget;
	private readonly effects: EffectPropertiesWidget;
	private readonly effectProperties: HTMLElement;
	private readonly fillColors: ColorPicker[] = [];
	private readonly fillDomNode: HTMLElement;
	private guide?: HTMLElement;
	private gridSwitch?: Switch;
	private exportSection?: ArtifactExportSection;
	private exportVersion?: string;
	private exportMode?: CanvasEditorWidget['currentMode'];
	private isCommittingColor = false;
	private colorPreview: CanvasShape | undefined;
	private readonly textSection: HTMLElement;
	private readonly typography: TextPropertiesWidget;
	private readonly imageProperties: HTMLElement;

	constructor(
		private readonly editor: CanvasEditorWidget,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		const { ownerDocument, workingCopy, selection, commands } = editor;
		this.domNode = h(ownerDocument, 'div', { className: 'ash-sessions-design-properties', attributes: { role: 'group' } });
		const pageView = workingCopy.isPageBased;
		this.domNode.classList.toggle('ash-canvas-page-properties', pageView);
		this.headingDomNode = h(ownerDocument, 'h2', { className: 'ash-design-properties-heading', attributes: { tabindex: '-1' } });
		this.domNode.append(this.headingDomNode);
		this.pageColor = this._register(createCanvasColorPicker(instantiation, ownerDocument, {
			compact: true,
			...(workingCopy.pageViewOptions?.backgroundLabels() ?? {
				color: localize('sessions.design.pageBackground', 'Page background'),
				value: localize('sessions.design.pageBackgroundColor', 'Page background color'),
				opacity: localize('sessions.design.pageBackgroundOpacity', 'Page background opacity (%)'),
			}),
		}));
		this._register(this.pageColor.onDidChangeColor(color => {
			const fill = Color.Format.CSS.formatHexA(color, true);
			if (this.currentPage) this.colorPreview = withCanvasPaintColor(this.currentPage, undefined, undefined, fill);
			else this.pageColorPreview = fill;
			editor.renderShapes();
		}));
		this._register(this.pageColor.onDidClose(() => {
			this.pageColorPreview = undefined;
			if (workingCopy.isPageBased) this.colorPreview = undefined;
			editor.renderShapes();
		}));
		this._register(this.pageColor.onDidCommitColor(color => this.commitColor(color, this.pageColor)));
		this.page = h(ownerDocument, 'div', { className: 'ash-design-page-properties' }, this.pageColor.domNode);
		const layer = this.createSection(localize('sessions.design.layer', 'Layer'));
		if (pageView) (layer.parentElement as HTMLDetailsElement).open = false;
		const layerNameLabel = localize('sessions.design.layerName', 'Layer name');
		const { field: nameField } = propertyFieldGroup(layer, layerNameLabel, true);
		this.nameInput = this._register(new InputBox(nameField, { presentation: 'compact', ariaLabel: layerNameLabel }));
		this.nameInput.inputElement.maxLength = 1024;
		this._register(addDisposableListener(this.nameInput.inputElement, 'change', () => {
			const shape = this.selectedShape;
			if (shape && !workingCopy.isBusy) { commands.updateShape({ ...shape, name: this.nameInput.value.trim() }); }
		}));
		this.arrangementProperties = this.createSection(localize('sessions.design.arrange', 'Arrange'));
		(this.arrangementProperties.parentElement as HTMLDetailsElement).open = false;
		const arrangeButton = (label: string, run: () => void, enabled: Arrangement): void => {
			const button = this._register(new Button(this.arrangementProperties, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label,
				onClick: run,
			}));
			this.arrangementButtons.push({ button, enabled });
		};
		arrangeButton(localize('sessions.design.duplicate', 'Duplicate'), () => { const ids = commands.duplicate(selection.ids); if (ids.length) { selection.set(ids); } editor.renderShapes(); }, 'hasIndependent');
		for (const [order, label] of canvasLayerOrderOptions) { arrangeButton(label, () => commands.reorder(selection.ids, order), 'hasIndependent'); }
		for (const [axis, alignment, label] of canvasAlignmentOptions) { arrangeButton(label, () => commands.align(selection.ids, axis, alignment), 'align'); }
		for (const [axis, label] of [['horizontal', localize('sessions.design.distributeHorizontal', 'Distribute horizontal spacing')], ['vertical', localize('sessions.design.distributeVertical', 'Distribute vertical spacing')]] as const) {
			arrangeButton(label, () => commands.distribute(selection.ids, axis), 'distribute');
		}
		if (!workingCopy.isPageBased) arrangeButton(localize('sessions.design.addAutoLayout', 'Add auto layout'), () => {
			const id = commands.addAutoLayout(selection.ids);
			if (id) { selection.set([id]); editor.renderShapes(); }
		}, 'layout');
		const position = this.createSection(pageView ? localize('sessions.design.layout', 'Layout') : localize('sessions.design.position', 'Position'));
		this.positionSection = position.parentElement as HTMLDetailsElement;
		const layout = this.createSection(pageView ? localize('sessions.design.propertySize', 'Size') : localize('sessions.design.layout', 'Layout'));
		this.layoutSection = layout.parentElement as HTMLDetailsElement;
		for (const [field, label] of [
			['x', localize('sessions.design.x', 'X')],
			['y', localize('sessions.design.y', 'Y')],
			['width', localize('sessions.design.width', 'Width')],
			['height', localize('sessions.design.height', 'Height')],
			['rotation', localize('sessions.design.rotation', 'Rotation')],
		] as const) {
			const size = field === 'width' || field === 'height';
			const parent = size ? layout : position;
			let input: HTMLInputElement;
			let box: InputBox | undefined;
			if (pageView) {
				input = propertyInput(this._store, propertyRow(parent, label), label, field === 'rotation' ? '°' : 'px');
			} else {
				box = this._register(new InputBox(parent, {
					presentation: 'compact', type: 'number', ariaLabel: label, selectOnFocus: true,
				}));
				box.step = 'any';
				box.element.classList.add('ash-canvas-property-prefixed');
				if (field === 'rotation') box.element.classList.add('ash-design-property-wide');
				box.element.prepend(h(ownerDocument, 'span', { className: 'ash-canvas-property-prefix', attributes: { 'aria-hidden': 'true' } }, field === 'width' ? 'W' : field === 'height' ? 'H' : label));
				input = box.inputElement;
			}
			if (size) input.min = '0.001';
			this.geometryInputs.set(field, { input, box });
			this._register(addDisposableListener(input, 'change', () => {
				const shape = this.selectedShape;
				if (shape && input.checkValidity() && Number.isFinite(input.valueAsNumber)) {
					commands.updateGeometry(shape, field, input.valueAsNumber);
				} else { editor.renderShapes(); }
			}));
		}
		this.appearanceProperties = this.createSection(localize('sessions.design.appearance', 'Appearance'));
		const fill = h(ownerDocument, 'div', { className: 'ash-design-property-wide ash-design-fill' }, h(ownerDocument, 'span', {}, localize('sessions.design.fill', 'Fill')));
		this.appearanceProperties.append(fill);
		this.fillDomNode = fill;
		fill.append(this.createFillPicker().domNode);
		this._register(workingCopy.model.onDidChange(() => {
			if (!this.isCommittingColor) { this.cancel(); }
		}));
		this.paints = this._register(new PaintPropertiesWidget(editor));
		this.appearanceProperties.append(this.paints.domNode);
		this.effectProperties = this.createSection(localize('sessions.design.effects', 'Effects'));
		this.effects = this._register(instantiation.createInstance(EffectPropertiesWidget, editor));
		this.effectProperties.append(this.effects.domNode);
		const textBody = pageView ? h(ownerDocument, 'section', { className: 'ash-design-property-section' }) : this.createSection(localize('sessions.design.typography', 'Typography'));
		this.typography = this._register(instantiation.createInstance(TextPropertiesWidget, editor));
		textBody.append(this.typography.domNode);
		this.textSection = pageView ? textBody : textBody.parentElement!;
		const pathFields = pageView ? this.appearanceProperties : this.createSection(canvasShapeNames.path.value);
		const path = () => this.selectedShape?.kind === 'path' ? this.selectedShape : undefined;
		this.fields(pathFields, 'wide').number(localize('sessions.design.strokeWidth', 'Stroke width'), () => path()?.strokeWidth, strokeWidth => {
			const shape = path();
			if (shape) commands.updateShape({ ...shape, strokeWidth });
		}, () => !!path(), { min: 0 });
		if (!pageView) {
			this.vectorProperties = this._register(instantiation.createInstance(VectorPropertiesWidget, editor));
			this.vectorProperties.addNodeFields(pathFields);
			this.shapeSections.push(this.vectorProperties.domNode);
			this.updates.push(() => { pathFields.parentElement!.hidden = !path(); });
		}
		this.imageProperties = this.createSection(localize('sessions.design.imageCrop', 'Image crop'));
		if (pageView) {
			// Keep the page's primary fields first in both reading and keyboard order.
			this.shapeSections.push(this.textSection, this.layoutSection, this.positionSection, this.imageProperties.parentElement!,
				this.appearanceProperties.parentElement!, this.effectProperties.parentElement!, layer.parentElement!, this.arrangementProperties.parentElement!);
		}
		const image = () => this.selectedShape?.kind === 'image' ? this.selectedShape : undefined;
		const cropFields = this.fields(this.imageProperties);
		for (const [field, label] of [
			['x', localize('sessions.design.cropX', 'Crop left (%)')],
			['y', localize('sessions.design.cropY', 'Crop top (%)')],
			['width', localize('sessions.design.cropWidth', 'Crop width (%)')],
			['height', localize('sessions.design.cropHeight', 'Crop height (%)')],
		] as const) {
			cropFields.number(label, () => (image()?.crop[field] ?? 0) * 100, value => {
				const shape = image();
				if (!shape) return;
				const crop = { ...shape.crop, [field]: value / 100 };
				if (crop.x + crop.width > 1 || crop.y + crop.height > 1) {
					return localize('sessions.design.cropOutside', 'Keep the crop inside the original image.');
				}
				commands.updateShape({ ...shape, crop });
			}, undefined, { min: field === 'width' || field === 'height' ? 0.001 : 0, max: 100 });
		}
		if (!pageView) this.createLayoutControls(layout);
		this.bindLinks();
	}

	private createLayoutControls(layout: HTMLElement): void {
		const { ownerDocument, commands } = this.editor;
		const frameProperties = h(ownerDocument, 'div', { className: 'ash-design-frame-properties ash-design-property-wide' });
		layout.append(frameProperties);
		const frame = () => this.selectedShape?.kind === 'frame' ? this.selectedShape : undefined;
		this.fields(frameProperties, 'wide').checkbox(localize('sessions.design.clip', 'Clip contents'), () => !!frame()?.clip, value => {
			const shape = frame();
			if (shape) commands.updateShape({ ...shape, clip: value });
		}, undefined, () => {
			const shape = frame();
			return !!shape && !shape.instance && !this.editor.selection.plan.hasInstanceChild;
		});
		const autoLayoutProperties = this.createSection(localize('sessions.design.autoLayout', 'Auto layout'));
		const autoLayoutFields = h(ownerDocument, 'div', { className: 'ash-design-layout-fields ash-design-property-wide' });
		this.fields(autoLayoutProperties).select(localize('sessions.design.layoutFlow', 'Layout flow'), [
			['none', localize('sessions.design.freeLayout', 'Free layout')], ['horizontal', localize('sessions.design.horizontal', 'Horizontal')], ['vertical', localize('sessions.design.vertical', 'Vertical')], ['grid', localize('sessions.design.gridLayout', 'Grid')],
		], () => this.selectedShape?.kind === 'frame' ? this.selectedShape.autoLayout?.direction ?? 'none' : 'none', value => {
			const frame = this.selectedShape;
			if (frame?.kind !== 'frame') { return; }
			if (value === 'none') { const { autoLayout: _layout, ...free } = frame; commands.updateShape(free); }
			else if (frame.autoLayout) { this.updateAutoLayout({ ...frame.autoLayout, direction: value, ...(value === 'grid' ? { wrap: false, grid: frame.autoLayout.grid ?? this.defaultGrid() } : {}) }); }
			else {
				this.updateAutoLayout({ direction: value, ...(value === 'grid' ? { grid: this.defaultGrid() } : {}), gap: 12, padding: { top: 12, right: 12, bottom: 12, left: 12 }, align: 'start', justify: 'start', width: 'fixed', height: 'fixed' });
			}
		});
		autoLayoutProperties.append(autoLayoutFields);
		const autoLayout = this.fields(autoLayoutFields);
		for (const [axis, label] of [['width', localize('sessions.design.frameWidthSizing', 'Frame width sizing')], ['height', localize('sessions.design.frameHeightSizing', 'Frame height sizing')]] as const) {
			autoLayout.select(label, [['fixed', localize('sessions.design.fixed', 'Fixed')], ['hug', localize('sessions.design.hug', 'Hug contents')]], () => this.selectedShape?.kind === 'frame' ? this.selectedShape.autoLayout?.[axis] ?? 'fixed' : 'fixed', value => {
				const frame = this.selectedShape;
				if (frame?.kind === 'frame' && frame.autoLayout) { this.updateAutoLayout({ ...frame.autoLayout, [axis]: value }, axis); }
			});
		}
		const notGrid = () => this.selectedLayout?.direction !== 'grid';
		const alignmentOptions = [['start', localize('sessions.design.start', 'Start')], ['center', localize('sessions.design.center', 'Center')], ['end', localize('sessions.design.end', 'End')]] as const;
		autoLayout.select(localize('sessions.design.crossAlignment', 'Cross-axis alignment'), alignmentOptions, () => this.selectedShape?.kind === 'frame' ? this.selectedShape.autoLayout?.align ?? 'start' : 'start', value => {
			const frame = this.selectedShape;
			if (frame?.kind === 'frame' && frame.autoLayout) { this.updateAutoLayout({ ...frame.autoLayout, align: value }); }
		}, notGrid);
		autoLayout.select(localize('sessions.design.mainAlignment', 'Main-axis alignment'), [...alignmentOptions, ['space-between', localize('sessions.design.spaceBetween', 'Space between')]], () => this.selectedShape?.kind === 'frame' ? this.selectedShape.autoLayout?.justify ?? 'start' : 'start', value => {
			const frame = this.selectedShape;
			if (frame?.kind === 'frame' && frame.autoLayout) { this.updateAutoLayout({ ...frame.autoLayout, justify: value }); }
		}, notGrid);
		autoLayout.select(localize('sessions.design.wrap', 'Wrap'), [['none', localize('sessions.design.noWrap', 'No wrap')], ['wrap', localize('sessions.design.wrap', 'Wrap')]], () => this.selectedLayout?.wrap ? 'wrap' : 'none', value => {
			const current = this.selectedLayout;
			if (current && current.direction !== 'grid') { this.updateAutoLayout({ ...current, wrap: value === 'wrap' }); }
		}, notGrid);
		const crossGap = autoLayout.number(localize('sessions.design.lineGap', 'Line gap'), () => this.selectedLayout?.crossGap ?? this.selectedLayout?.gap ?? 0, value => {
			if (this.selectedLayout) this.updateAutoLayout({ ...this.selectedLayout, crossGap: value });
		}, () => !!this.selectedLayout?.wrap || this.selectedLayout?.direction === 'grid', { min: 0 });
		const gap = autoLayout.number(localize('sessions.design.gap', 'Gap'), () => this.selectedLayout?.gap ?? 0, value => {
			if (this.selectedLayout) this.updateAutoLayout({ ...this.selectedLayout, gap: value });
		});
		this.updates.push(() => {
			const grid = this.selectedLayout?.direction === 'grid';
			for (const [control, label] of [
				[crossGap, grid ? localize('sessions.design.rowGap', 'Row gap') : localize('sessions.design.lineGap', 'Line gap')],
				[gap, grid ? localize('sessions.design.columnGap', 'Column gap') : localize('sessions.design.gap', 'Gap')],
			] as const) {
				control.input.setAttribute('aria-label', label);
				control.label.textContent = label;
			}
		});
		for (const [field, label] of [
			['top', localize('sessions.design.paddingTop', 'Padding top')], ['right', localize('sessions.design.paddingRight', 'Padding right')], ['bottom', localize('sessions.design.paddingBottom', 'Padding bottom')], ['left', localize('sessions.design.paddingLeft', 'Padding left')],
		] as const) {
			autoLayout.number(label, () => this.selectedLayout?.padding[field] ?? 0, value => {
				const current = this.selectedLayout;
				if (current) this.updateAutoLayout({ ...current, padding: { ...current.padding, [field]: value } });
			});
		}
		const sizingProperties = this.createSection(localize('sessions.design.childSizing', 'Child sizing'));
		for (const [axis, label] of [['width', localize('sessions.design.widthSizing', 'Width sizing')], ['height', localize('sessions.design.heightSizing', 'Height sizing')]] as const) {
			this.fields(sizingProperties).select(label, [['fixed', localize('sessions.design.fixed', 'Fixed')], ['fill', localize('sessions.design.fillContainer', 'Fill container')]], () => this.selectedShape?.sizing?.[axis] ?? 'fixed', value => {
				const shape = this.selectedShape;
				const parent = this.selectedParent;
				if (!shape || shape.kind === 'group' || !parent?.autoLayout) { return; }
				const updated = { ...shape, sizing: { width: 'fixed' as const, height: 'fixed' as const, ...shape.sizing, [axis]: value } };
				const updates: CanvasShape[] = [updated.kind === 'frame' && updated.autoLayout ? { ...updated, autoLayout: { ...updated.autoLayout, [axis]: 'fixed' } } : updated];
				if (value === 'fill') { updates.push({ ...parent, autoLayout: { ...parent.autoLayout, [axis]: 'fixed' } }); }
				commands.updateShapes(updates);
			});
		}
		const gridProperties = this.createSection(localize('sessions.design.gridTracks', 'Grid tracks'));
		this.createGridControls(gridProperties);
		const gridCellProperties = this.createSection(localize('sessions.design.gridCell', 'Grid cell'));
		this.createGridCellControls(gridCellProperties, alignmentOptions);
		const limitsProperties = this.createSection(localize('sessions.design.sizeLimits', 'Size limits'));
		this.createSizeLimitControls(limitsProperties);
		const constraintsProperties = this.createSection(localize('sessions.design.constraints', 'Constraints'));
		for (const [axis, label, start, end, stretch] of [
			['horizontal', localize('sessions.design.horizontalConstraint', 'Horizontal constraint'), localize('sessions.design.left', 'Left'), localize('sessions.design.right', 'Right'), localize('sessions.design.leftRight', 'Left and right')],
			['vertical', localize('sessions.design.verticalConstraint', 'Vertical constraint'), localize('sessions.design.top', 'Top'), localize('sessions.design.bottom', 'Bottom'), localize('sessions.design.topBottom', 'Top and bottom')],
		] as const) {
			this.fields(constraintsProperties).select(label, [['start', start], ['center', localize('sessions.design.center', 'Center')], ['end', end], ['stretch', stretch], ['scale', localize('sessions.design.scale', 'Scale')]], () => this.selectedShape?.constraints?.[axis] ?? 'start', value => {
				const shape = this.selectedShape;
				if (shape && !(shape.kind === 'group' && (value === 'stretch' || value === 'scale'))) { commands.updateShape({ ...shape, constraints: { horizontal: 'start', vertical: 'start', ...shape.constraints, [axis]: value } }); }
			}, undefined, undefined, value => this.selectedShape?.kind === 'group' && (value === 'stretch' || value === 'scale'));
		}
		this.updates.push(() => {
			const shape = this.selectedShape, parent = this.selectedParent;
			const inherited = !!shape && this.editor.selection.plan.hasInstanceChild;
			frameProperties.hidden = autoLayoutProperties.parentElement!.hidden = !frame();
			autoLayoutFields.hidden = !this.selectedLayout;
			constraintsProperties.parentElement!.hidden = !shape || !parent || !!parent.autoLayout && shape.layoutPositioning !== 'absolute' || inherited;
			sizingProperties.parentElement!.hidden = !shape || shape.kind === 'group' || !parent?.autoLayout || shape.layoutPositioning === 'absolute' || inherited;
			gridProperties.parentElement!.hidden = this.selectedLayout?.direction !== 'grid';
			gridCellProperties.parentElement!.hidden = parent?.autoLayout?.direction !== 'grid' || shape?.layoutPositioning === 'absolute' || inherited;
			limitsProperties.parentElement!.hidden = !shape || shape.kind === 'group' || !(this.selectedLayout || parent?.autoLayout || shape.sizeLimits);
		});
	}

	public get layoutGuide(): HTMLElement | undefined {
		if (!this.editor.hasGrid) return undefined;
		if (!this.guide) {
			const ownerDocument = this.domNode.ownerDocument;
			const row = h(ownerDocument, 'div', { className: 'ash-design-guide-row' });
			this.gridSwitch = this._register(new Switch(row, {
				label: localize('sessions.design.gridSize', 'Grid · {0} px', this.editor.gridSize),
				contentPlacement: 'before-control',
				checked: this.editor.showGrid,
				onChange: checked => this.editor.setShowGrid(checked),
			}));
			this.guide = h(ownerDocument, 'section', {
				className: 'ash-design-property-section',
				attributes: { 'aria-label': localize('sessions.design.layoutGuide', 'Layout guide') },
			}, h(ownerDocument, 'h3', {}, localize('sessions.design.layoutGuide', 'Layout guide')), row);
		}
		return this.guide;
	}

	public getExportSection(): HTMLElement {
		if (!this.exportSection) {
			this.exportSection = this._register(new ArtifactExportSection(this.domNode.ownerDocument,
				action => this.editor.runFileOperation(async () => action.run())));
		}
		this.updateExport();
		return this.exportSection.element;
	}

	private updateExport(): void {
		if (!this.exportSection) return;
		const editor = this.editor;
		const copy = editor.workingCopy;
		if (this.exportVersion === copy.model.version && this.exportMode === editor.currentMode) {
			this.exportSection.refresh();
			return;
		}
		this.exportVersion = copy.model.version;
		this.exportMode = editor.currentMode;
		this.exportSection.update(canvasExportSource(copy, { editor }));
	}

	public get background(): string | undefined { return this.pageColorPreview ?? this.editor.workingCopy.model.value.background; }

	public get preview(): CanvasShape | undefined { return this.vectorProperties?.preview ?? this.colorPreview; }

	public cancel(): void {
		this.vectorProperties?.cancel();
		ColorPicker.cancelPickers(this.domNode);
		for (const picker of this.fillColors) { picker.cancel(); }
	}

	/** The inspector and contextual toolbar share the same preview, commit and undo behavior. */
	public createFillPicker(presentation: 'field' | 'swatch' = 'field'): ColorPicker {
		const picker = this._register(createCanvasColorPicker(this.instantiation, this.domNode.ownerDocument, {
			swatchOnly: presentation === 'swatch',
			compact: presentation === 'field',
			color: localize('sessions.design.fill', 'Fill'),
			value: localize('sessions.design.fillColor', 'Fill color'),
			opacity: localize('sessions.design.fillOpacity', 'Fill opacity (%)'),
			getDocumentColors: () => [...new Set(this.editor.workingCopy.model.shapeEntries.filter(({ shape }) => (shape.kind !== 'group' || !!shape.booleanOperation) && shape.kind !== 'image').flatMap(({ shape }) => canvasPaints(shape).flatMap(paint => paint.type === 'solid' ? [paint.color.toLowerCase()] : paint.stops.map(stop => stop.color.toLowerCase()))))].map(fill => Color.Format.CSS.parseHex(fill)!),
		}));
		this.fillColors.push(picker);
		this._register(picker.onDidChangeColor(color => {
			const selected = this.selectedShape; if (!selected) { return; }
			const shape = canvasFillTarget(this.editor.workingCopy.kind, selected);
			this.colorPreview = withCanvasPaintColor(shape, this.editor.selection.paintId, this.editor.selection.gradientStopId, Color.Format.CSS.formatHexA(color, true));
			this.editor.renderShapes();
		}));
		this._register(picker.onDidClose(() => { this.colorPreview = undefined; this.editor.renderShapes(); }));
		this._register(picker.onDidCommitColor(color => this.commitColor(color, picker)));
		return picker;
	}

	public focusImageCrop(): void {
		const field = this.imageProperties.querySelector('input');
		if (this.selectedShape?.kind !== 'image' || !field) return;
		this.imageProperties.closest('details')?.setAttribute('open', '');
		field.focus();
		field.select();
	}

	private fillColor(target: CanvasShape, selected: CanvasShape): string {
		if (target === selected) return this.paints.color;
		const paint = canvasPaints(target)[0];
		return paint?.type === 'solid' ? paint.color : paint?.stops[0]?.color ?? target.fill;
	}

	private get pageBackground(): string {
		if (!this.currentPage) return this.editor.workingCopy.model.value.background ?? '#ffffff';
		const paint = this.currentPage.fills?.[0];
		return paint?.type === 'solid' ? paint.color : paint?.stops[0]?.color ?? this.currentPage.fill;
	}

	private commitColor(color: Color, target: ColorPicker): void {
		const selected = this.selectedShape;
		const shape = selected && canvasFillTarget(this.editor.workingCopy.kind, selected);
		const isPage = target === this.pageColor;
		if (isPage && this.editor.workingCopy.isPageBased && (!this.currentPage || this.currentPage.locked)) return;
		if (this.editor.workingCopy.isBusy || (isPage ? this.editor.selection.ids.size > 0 : !shape || shape.locked || selected?.locked)) { return; }
		const fill = Color.Format.CSS.formatHexA(color, true);
		this.colorPreview = undefined;
		this.pageColorPreview = undefined;
		if (fill.toLowerCase() === (isPage ? this.pageBackground : this.fillColor(shape!, selected!)).toLowerCase()) { this.editor.renderShapes(); return; }
		this.isCommittingColor = true;
		try {
			if (!isPage) this.editor.commands.updateShape(withCanvasPaintColor(shape!, this.editor.selection.paintId, this.editor.selection.gradientStopId, fill));
			else if (this.currentPage) this.editor.commands.updateShape(withCanvasPaintColor(this.currentPage, undefined, undefined, fill));
			else this.editor.commands.setBackground(fill);
		} finally { this.isCommittingColor = false; }
	}

	private bindLinks(): void {
		const { editor } = this;
		const scope = editor.contextKeys;
		if (!getCanvasDocumentOptions(this.editor.workingCopy.kind)?.editableObjectLink) return;
		const title = localize({ bundle: 'ash.artifacts', key: 'sheetLink' }, 'Link');
		const body = this.createSection(title);
		const section = body.parentElement!;
		if (this.editor.workingCopy.isPageBased) this.shapeSections.push(section);
		section.hidden = true;
		const row = h(body.ownerDocument, 'div', { className: 'ash-design-property-wide' });
		body.append(row);
		const controls = this._register(this.instantiation.createInstance(ArtifactLinkProperties, row, Menus.CanvasObjectLinkProperties, title, scope, editor));
		let last: { href?: string; version: string; } | undefined;
		const updateLinks = () => {
			const text = scope.getValue(canvasTextSelection.key);
			section.hidden = !this.domNode.classList.contains('visible') || (!text && !scope.getValue(canvasCanLink.key));
			if (section.hidden) return;
			const shape = editor.objectContext.current?.[0];
			const href = text ? editor.getContribution(CanvasTextToolbar)?.linkHref : shape && canvasObjectLink(shape)?.href;
			const version = editor.workingCopy.model.version;
			if (last?.version === version && last.href === href) return;
			last = { version, href };
			controls.update(href ? canvasLinkTargets.getTargets(editor).label(href) : undefined);
		};
		// View changes fire after text and object contributions have updated their selection state.
		this._register(editor.onDidChangeView(updateLinks));
		this._register(editor.text.onDidChangeSelection(updateLinks));
	}

	private createSection(title: string): HTMLElement {
		const ownerDocument = this.domNode.ownerDocument;
		const section = h(ownerDocument, 'details', { className: 'ash-design-property-section', properties: { open: true } });
		const summary = h(ownerDocument, 'summary', {}, title, h(ownerDocument, 'span', { className: 'ash-design-property-disclosure', attributes: { 'aria-hidden': 'true' } }));
		const body = h(ownerDocument, 'div', { className: 'ash-design-property-fields', attributes: { role: 'group', 'aria-label': title } });
		section.append(summary, body);
		if (!this.editor.workingCopy.isPageBased) this.shapeSections.push(section);
		return body;
	}

	private get selectedParent(): Extract<CanvasShape, { kind: 'frame'; }> | undefined {
		const parent = this.editor.selection.singleEntry?.parent;
		return parent?.kind === 'frame' ? parent : undefined;
	}

	private updateAutoLayout(autoLayout: CanvasAutoLayout, sizingAxis?: 'width' | 'height'): void {
		const frame = this.selectedShape;
		if (frame?.kind !== 'frame') { return; }
		// Hug owns this dimension; remove competing fill settings in the same edit.
		const children = frame.children.map(child => child.sizing ? { ...child, sizing: { width: autoLayout.width === 'hug' ? 'fixed' as const : child.sizing.width, height: autoLayout.height === 'hug' ? 'fixed' as const : child.sizing.height } } : child);
		this.editor.commands.updateShape({ ...frame, autoLayout, children, ...(sizingAxis && frame.sizing ? { sizing: { ...frame.sizing, [sizingAxis]: 'fixed' } } : {}) });
	}

	private get selectedLayout(): CanvasAutoLayout | undefined {
		const shape = this.selectedShape;
		return shape?.kind === 'frame' ? shape.autoLayout : undefined;
	}

	private defaultGrid(): CanvasGrid {
		return { columns: [{ sizing: 'fill', value: 1 }, { sizing: 'fill', value: 1 }], rows: [{ sizing: 'fill', value: 1 }], autoRows: true, positioning: 'auto' };
	}

	private updateGrid(grid: CanvasGrid): void {
		const frame = this.selectedShape;
		if (frame?.kind !== 'frame' || !frame.autoLayout) { return; }
		// Removing tracks preserves objects, clamps spans and moves manual anchors into
		// the remaining grid. The layout owner then relocates any colliding cells.
		const children = frame.children.map(child => {
			if (!child.gridCell) { return child; }
			const cell = { ...child.gridCell };
			if (grid.columns.length < (frame.autoLayout!.grid?.columns.length ?? 0)) {
				if (cell.columnSpan !== undefined) { cell.columnSpan = Math.min(cell.columnSpan, grid.columns.length); }
				if (cell.column !== undefined) { cell.column = Math.min(cell.column, grid.columns.length - (cell.columnSpan ?? 1) + 1); }
			}
			if (!grid.autoRows && (frame.autoLayout!.grid?.autoRows || grid.rows.length < (frame.autoLayout!.grid?.rows.length ?? 0))) {
				if (cell.rowSpan !== undefined) { cell.rowSpan = Math.min(cell.rowSpan, grid.rows.length); }
				if (cell.row !== undefined) { cell.row = Math.min(cell.row, grid.rows.length - (cell.rowSpan ?? 1) + 1); }
			}
			return { ...child, gridCell: cell };
		});
		this.editor.commands.updateShape({ ...frame, children, autoLayout: { ...frame.autoLayout, grid } });
	}

	private createGridControls(container: HTMLElement): void {
		const controls = this.fields(container);
		const ownerDocument = this.domNode.ownerDocument;
		for (const [axis, label] of [['columns', localize('sessions.design.gridColumns', 'Columns')], ['rows', localize('sessions.design.gridRows', 'Rows')]] as const) {
			controls.optionalNumber(label, () => {
				const grid = this.selectedLayout?.grid;
				return axis === 'rows' && grid?.autoRows ? undefined : grid?.[axis].length ?? 1;
			}, value => {
				const grid = this.selectedLayout?.grid;
				if (!grid) { return; }
				const tracks = value === undefined ? grid[axis] : Array.from({ length: value }, (_, index) => grid[axis][index] ?? { sizing: 'fill', value: 1 } as const);
				this.updateGrid({ ...grid, [axis]: tracks, ...(axis === 'rows' ? { autoRows: value === undefined } : {}) });
			}, undefined, { min: 1, max: 1000, integer: true, placeholder: axis === 'rows' ? localize('sessions.design.automatic', 'Auto') : undefined });
		}
		controls.select(localize('sessions.design.gridPositioning', 'Cell positioning'), [['auto', localize('sessions.design.automatic', 'Auto')], ['manual', localize('sessions.design.manual', 'Manual')]], () => this.selectedLayout?.grid?.positioning ?? 'auto', value => {
			const frame = this.selectedShape;
			const grid = this.selectedLayout?.grid;
			if (frame?.kind !== 'frame' || !grid) { return; }
			const cells = canvasGridLayout.get(frame)!.cells;
			const children = value === 'manual' ? frame.children.map(child => {
				const cell = cells.get(child.id);
				return cell ? { ...child, gridCell: { ...child.gridCell, column: cell.column + 1, row: cell.row + 1 } } : child;
			}) : frame.children;
			this.editor.commands.updateShape({ ...frame, children, autoLayout: { ...frame.autoLayout!, grid: { ...grid, positioning: value, ...(value === 'auto' ? { autoRows: true } : {}) } } });
		});
		for (const [axis, label, trackLabel, sizingLabel, valueLabel] of [
			['columns', localize('sessions.design.gridColumns', 'Columns'), localize('sessions.design.columnTrack', 'Column track'), localize('sessions.design.columnSizing', 'Column sizing'), localize('sessions.design.columnValue', 'Column pixels / fraction')],
			['rows', localize('sessions.design.gridRows', 'Rows'), localize('sessions.design.rowTrack', 'Row track'), localize('sessions.design.rowSizing', 'Row sizing'), localize('sessions.design.rowValue', 'Row pixels / fraction')],
		] as const) {
			const fields = h(ownerDocument, 'div', { className: 'ash-design-layout-fields ash-design-property-wide', attributes: { role: 'group', 'aria-label': label } });
			container.append(fields);
			let selectedIndex = 0;
			let frameId: string | undefined;
			const track = (): CanvasGridTrack => this.selectedLayout?.grid?.[axis][selectedIndex] ?? { sizing: 'fill', value: 1 };
			const change = (track: CanvasGridTrack): void => {
				const grid = this.selectedLayout?.grid;
				if (!grid) { return; }
				const tracks = Array.from({ length: Math.max(grid[axis].length, selectedIndex + 1) }, (_, index) => index === selectedIndex ? track : grid[axis][index] ?? { sizing: 'fill', value: 1 } as const);
				this.updateGrid({ ...grid, [axis]: tracks });
			};
			this.fields(fields, 'wide').index(trackLabel, () => {
				const frame = this.selectedShape;
				const grid = this.selectedLayout?.grid;
				if (frameId !== frame?.id) { selectedIndex = 0; frameId = frame?.id; }
				const count = axis === 'rows' && grid?.autoRows && frame?.kind === 'frame'
					? Math.max(1, canvasGridLayout.get(frame)!.rows.length) : grid?.[axis].length ?? 1;
				selectedIndex = Math.min(selectedIndex, count - 1);
				return count;
			}, () => selectedIndex, index => { selectedIndex = index; });
			const controls = this.fields(fields);
			controls.select(sizingLabel, [['fixed', localize('sessions.design.fixed', 'Fixed')], ['hug', localize('sessions.design.hug', 'Hug contents')], ['fill', localize('sessions.design.fillContainer', 'Fill container')]], () => track().sizing, value => {
				change(value === 'hug' ? { sizing: 'hug' } : { sizing: value, value: value === 'fill' ? 1 : 100 });
			});
			controls.number(valueLabel, () => { const current = track(); return current.sizing === 'hug' ? undefined : current.value; }, value => {
				const current = track();
				if (current.sizing !== 'hug') change({ ...current, value });
			}, () => track().sizing !== 'hug', { min: 0.001 });
		}
	}

	private createGridCellControls(gridCellProperties: HTMLElement, alignments: readonly (readonly ['start' | 'center' | 'end', string])[]): void {
		const controls = this.fields(gridCellProperties);
		for (const [field, label] of [
			['column', localize('sessions.design.cellColumn', 'Column')], ['row', localize('sessions.design.cellRow', 'Row')],
			['columnSpan', localize('sessions.design.columnSpan', 'Column span')], ['rowSpan', localize('sessions.design.rowSpan', 'Row span')],
		] as const) {
			const control = controls.number(label, () => this.selectedShape?.gridCell?.[field] ?? 1, value => {
				const shape = this.selectedShape;
				if (!shape || value === undefined) { return; }
				const axis = field === 'columnSpan' ? 'width' : field === 'rowSpan' ? 'height' : undefined;
				let updated: CanvasShape = { ...shape, gridCell: { ...shape.gridCell, [field]: value } };
				if (axis && value > 1 && shape.kind !== 'group') {
					updated = { ...updated, sizing: { width: 'fixed', height: 'fixed', ...shape.sizing, [axis]: 'fill' } };
					if (updated.kind === 'frame' && updated.autoLayout) { updated = { ...updated, autoLayout: { ...updated.autoLayout, [axis]: 'fixed' } }; }
				}
				this.editor.commands.updateShape(updated);
			}, () => (field !== 'column' && field !== 'row') || this.selectedParent?.autoLayout?.grid?.positioning === 'manual', {
				min: 1, max: 1000, integer: true,
				enabled: () => !field.endsWith('Span') || this.selectedShape?.kind !== 'group',
			});
			this.updates.push(() => {
				const grid = this.selectedParent?.autoLayout?.grid;
				if (field === 'column' || field === 'columnSpan') { control.input.max = String(grid?.columns.length ?? 1000); }
			});
		}
		for (const [axis, label] of [['horizontal', localize('sessions.design.cellHorizontalAlignment', 'Horizontal cell alignment')], ['vertical', localize('sessions.design.cellVerticalAlignment', 'Vertical cell alignment')]] as const) {
			controls.select(label, alignments, () => this.selectedShape?.gridCell?.[axis] ?? 'start', value => {
				const shape = this.selectedShape;
				if (shape) { this.editor.commands.updateShape({ ...shape, gridCell: { ...shape.gridCell, [axis]: value } }); }
			});
		}
	}

	private createSizeLimitControls(limitsProperties: HTMLElement): void {
		const controls = this.fields(limitsProperties);
		for (const [field, label, opposite] of [
			['minWidth', localize('sessions.design.minWidth', 'Min width'), 'maxWidth'], ['maxWidth', localize('sessions.design.maxWidth', 'Max width'), 'minWidth'],
			['minHeight', localize('sessions.design.minHeight', 'Min height'), 'maxHeight'], ['maxHeight', localize('sessions.design.maxHeight', 'Max height'), 'minHeight'],
		] as const) {
			controls.optionalNumber(label, () => this.selectedShape?.sizeLimits?.[field], value => {
				const shape = this.selectedShape;
				if (!shape || shape.kind === 'group') { return; }
				const other = shape.sizeLimits?.[opposite];
				if (value !== undefined && other !== undefined && (field.startsWith('min') ? value > other : value < other)) {
					return localize('sessions.design.sizeLimitsOrder', 'Minimum must not exceed maximum.');
				}
				const sizeLimits = { ...shape.sizeLimits };
				if (value === undefined) { delete sizeLimits[field]; } else { sizeLimits[field] = value; }
				const { sizeLimits: _limits, ...rest } = shape;
				this.editor.commands.updateShape({ ...rest, ...(Object.keys(sizeLimits).length ? { sizeLimits } : {}), ...(shape.kind === 'text' && field === 'maxHeight' && value !== undefined ? { maxLines: undefined } : {}) });
			}, undefined, { min: field.startsWith('min') ? 0 : 0.001, placeholder: localize('sessions.design.noLimit', 'None') });
		}
	}

	private fields(container: HTMLElement, layout: 'paired' | 'wide' = 'paired') {
		return bindPropertyFields(this._store, container, this.updates, () => !this.editor.workingCopy.isBusy, () => this.editor.renderShapes(), layout);
	}

	private get selectedShape(): CanvasShape | undefined {
		return this.editor.selection.singleShape;
	}

	public getActions(): readonly IAction[] {
		return this.vectorProperties?.getActions(true).filter(action => action.enabled) ?? [];
	}

	public applyPreview(): boolean {
		return this.vectorProperties?.applyPreview() ?? false;
	}

	public focus(): void {
		if (!this.selectedShape) { this.headingDomNode.focus(); return; }
		this.positionSection.open = true;
		if (this.geometryInputs.get('x')!.input.disabled) { this.layoutSection.open = true; this.geometryInputs.get('width')!.input.focus(); }
		else { this.geometryInputs.get('x')!.input.focus(); }
	}

	public update(shape: CanvasShape | undefined, isVisible: boolean, page?: CanvasShape): void {
		this.currentPage = page;
		this.vectorProperties?.update(); this.paints.update(); this.effects.update();
		if (!isVisible || this.editor.workingCopy.isBusy) { this.cancel(); }
		this.domNode.classList.toggle('visible', isVisible);
		this.headingDomNode.hidden = this.editor.workingCopy.isPageBased && !!shape;
		this.page.hidden = this.editor.selection.ids.size > 0 || this.editor.workingCopy.isPageBased && !page;
		this.pageColor.setColor(Color.Format.CSS.parseHex(this.pageBackground)!, page?.id ?? this.editor.workingCopy.model.value.documentId);
		this.pageColor.enabled = !this.editor.workingCopy.isBusy && !this.page.hidden && !page?.locked;
		if (this.gridSwitch) this.gridSwitch.checked = this.editor.showGrid;
		if (!shape) { for (const picker of this.fillColors) { picker.enabled = false; } }
		this.nameInput.element.closest('details')!.hidden = !shape;
		this.nameInput.value = shape?.name ?? '';
		this.nameInput.enabled = !this.editor.workingCopy.isBusy;
		const { selection, workingCopy } = this.editor;
		this.arrangementProperties.parentElement!.hidden = selection.ids.size === 0;
		const plan = !workingCopy.isBusy && selection.ids.size > 0 && selection.plan;
		for (const { button, enabled } of this.arrangementButtons) button.enabled = !!plan && plan[enabled];
		const parent = this.selectedParent;
		const inherited = !!shape && selection.plan.hasInstanceChild;
		const paintParent = shape && selection.singleEntry?.parent;
		const booleanChild = paintParent?.kind === 'group' && !!paintParent.booleanOperation;
		for (const refresh of this.updates) { refresh(); }
		this.positionSection.hidden = this.layoutSection.hidden = !shape;
		this.updateExport();
		this.effectProperties.parentElement!.hidden = !shape; this.appearanceProperties.parentElement!.hidden = !shape; this.fillDomNode.hidden = !shape || shape.kind === 'group' && !shape.booleanOperation || shape.kind === 'image' || !this.paints.paint;
		this.textSection.hidden = shape?.kind !== 'text';
		if (shape?.kind !== 'text') { this.typography.update(undefined); }
		this.imageProperties.parentElement!.hidden = shape?.kind !== 'image';
		if (!shape) {
			this.headingDomNode.textContent = this.editor.selection.ids.size > 1 ? localize('sessions.design.selectionCount', '{0} objects selected.', this.editor.selection.ids.size) : localize('sessions.design.page', 'Page');
			return;
		}
		this.headingDomNode.textContent = canvasShapeLabel(shape);
		for (const field of ['x', 'y', 'width', 'height', 'rotation'] as const) {
			const { input, box } = this.geometryInputs.get(field)!;
			// Suppress floating-point noise in the inspector without rounding the stored geometry.
			const value = shape[field];
			input.value = String(Number(this.editor.workingCopy.isPageBased ? value.toFixed(3) : value.toPrecision(15)));
			const disabled = this.editor.workingCopy.isBusy || ((field === 'x' || field === 'y') && !!parent?.autoLayout && shape.layoutPositioning !== 'absolute') || (inherited && (field === 'x' || field === 'y' || field === 'rotation' || shape.kind === 'text'));
			if (box) box.enabled = !disabled;
			else input.disabled = disabled;
		}
		const target = canvasFillTarget(this.editor.workingCopy.kind, shape);
		const color = Color.Format.CSS.parseHex(this.fillColor(target, shape))!;
		for (const picker of this.fillColors) {
			picker.setColor(color, `${shape.id}:${this.paints.paint?.id}:${this.editor.selection.gradientStopId}`);
			picker.enabled = !booleanChild && !this.editor.workingCopy.isBusy && !target.locked && !shape.locked && (target.kind !== 'group' || !!target.booleanOperation) && target.kind !== 'image';
		}
		this.typography.update(shape.kind === 'text' ? shape : undefined);
	}

	protected override disposeCore(): void {
		this.cancel();
		super.disposeCore();
	}

}
