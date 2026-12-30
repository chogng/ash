import type { ICanvasEditor } from '../canvasEditorBrowser.js';
import { bindPropertyFields } from './canvasPropertyFields.js';
import { canvasBlendLabel as blendLabel } from '../canvasLabels.js';
import { h } from '../../../../../base/browser/dom.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { addCanvasGradientStop, canvasBlendModes, canvasPaints, createCanvasPaint, getCanvasGradientStop, getCanvasPaint, maxGradientStops, moveCanvasGradientHandle, moveCanvasGradientStop, withCanvasPaint, type CanvasBlendMode, type CanvasPaint } from '../../common/model/canvasPaint.js';

export class PaintPropertiesWidget extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly updates: (() => void)[] = [];
	constructor(private readonly editor: ICanvasEditor) {
		super();
		const { ownerDocument: document, selection } = editor;
		this.domNode = h(document, 'div', { className: 'ash-design-property-fields ash-design-property-wide' });
		const { select, checkbox, action, number } = bindPropertyFields(this._store, this.domNode, this.updates, () => this.editable, () => editor.renderShapes());
		const canFill = () => this.canFill;
		const percent = { min: 0, max: 100, digits: 4 };
		select(localize('sessions.design.layerBlend', 'Layer blend mode'), [['pass-through', blendLabel('pass-through')], ...canvasBlendModes.map(mode => [mode, blendLabel(mode)] as const)], () => this.shape?.blendMode ?? 'pass-through', value => {
			const shape = this.shape;
			if (shape) {
				editor.commands.updateShape({ ...shape, blendMode: value as CanvasBlendMode | 'pass-through' });
			}
		});
		number(localize('sessions.design.layerOpacityPercent', 'Layer opacity (%)'), () => (this.shape?.opacity ?? 1) * 100, value => {
			if (this.shape) {
				editor.commands.updateShape({ ...this.shape, opacity: value / 100 });
			}
		}, undefined, percent);
		select(localize('sessions.design.paintLayer', 'Fill layer'),
			() => this.paints.map((paint, index) => [paint.id, localize('sessions.design.paintLayerName', '{0}: {1}', index + 1, this.typeLabel(paint.type))]),
			() => this.paint?.id ?? '', value => {
				selection.paintId = value;
				selection.gradientStopId = undefined;
			}, canFill);
		action(localize('sessions.design.paintAdd', 'Add fill'), () => {
			const paint = { ...createCanvasPaint('solid', '#000000'), opacity: .2 };
			this.setPaints([paint, ...this.paints]);
			selection.paintId = paint.id;
		}, () => this.paints.length < 64, canFill);
		action(localize('sessions.design.paintDuplicate', 'Duplicate fill'), () => {
			const paint = this.paint!;
			const copy = { ...paint, id: generateUuid(), ...(paint.type !== 'solid' ? { stops: paint.stops.map(stop => ({ ...stop, id: generateUuid() })) } : {}) };
			const values = this.paints.slice();
			values.splice(values.indexOf(paint), 0, copy);
			this.setPaints(values);
			selection.paintId = copy.id;
		}, () => !!this.paint && this.paints.length < 64, canFill);
		action(localize('sessions.design.paintRemove', 'Remove fill'), () => {
			this.setPaints(this.paints.filter(paint => paint.id !== this.paint?.id));
			selection.paintId = undefined;
		}, () => !!this.paint, canFill);
		for (const [direction, label] of [[-1, localize('sessions.design.paintUp', 'Move fill up')], [1, localize('sessions.design.paintDown', 'Move fill down')]] as const) {
			action(label, () => {
				const paints = this.paints.slice(), index = paints.indexOf(this.paint!);
				[paints[index], paints[index + direction]] = [paints[index + direction], paints[index]];
				this.setPaints(paints);
			}, () => !!this.paint && this.paints.indexOf(this.paint) + direction >= 0 && this.paints.indexOf(this.paint) + direction < this.paints.length, canFill);
		}
		checkbox(localize('sessions.design.paintVisible', 'Fill visible'), () => this.paint?.visible !== false,
			visible => { if (this.paint) this.edit({ ...this.paint, visible }); }, () => this.canFill && !!this.paint);
		select(localize('sessions.design.paintType', 'Fill type'), (['solid', 'linear', 'radial', 'angular', 'diamond'] as const).map(type => [type, this.typeLabel(type)]), () => this.paint?.type ?? 'solid', value => {
			const paint = this.paint;
			if (!paint) {
				return;
			}
			const next = createCanvasPaint(value as CanvasPaint['type'], paint.type === 'solid' ? paint.color : paint.stops[0].color);
			this.edit({
				...next,
				id: paint.id,
				...(paint.opacity !== undefined ? { opacity: paint.opacity } : {}),
				...(paint.visible !== undefined ? { visible: paint.visible } : {}),
				...(paint.blendMode !== undefined ? { blendMode: paint.blendMode } : {}),
				...(next.type !== 'solid' && paint.type !== 'solid' ? { stops: paint.stops, handles: paint.handles } : {})
			});
			selection.editingGradient = next.type !== 'solid';
			selection.editingBlur = false;
			selection.gradientStopId = undefined;
		}, () => this.canFill && !!this.paint);
		number(localize('sessions.design.paintOpacity', 'Paint opacity (%)'), () => (this.paint?.opacity ?? 1) * 100, value => {
			if (this.paint) {
				this.edit({ ...this.paint, opacity: value / 100 });
			}
		}, () => this.canFill && !!this.paint, percent);
		select(localize('sessions.design.paintBlend', 'Fill blend mode'), canvasBlendModes.map(mode => [mode, blendLabel(mode)]), () => this.paint?.blendMode ?? 'normal', value => {
			if (this.paint) {
				this.edit({ ...this.paint, blendMode: value as CanvasBlendMode });
			}
		}, () => this.canFill && !!this.paint, () => !this.shape?.styleBindings?.fill);
		select(localize('sessions.design.gradientStop', 'Gradient stop'),
			() => (this.gradient?.stops ?? []).map((stop, index) => [stop.id, localize('sessions.design.gradientStopName', '{0}: {1}%', index + 1, Math.round(stop.position * 10000) / 100)]),
			() => this.stop?.id ?? '', value => { selection.gradientStopId = value; }, () => !!this.gradient);
		number(localize('sessions.design.gradientStopPosition', 'Gradient stop position (%)'), () => this.stop ? this.stop.position * 100 : undefined, value => {
			const paint = this.gradient, stop = this.stop;
			if (paint && stop) this.edit(moveCanvasGradientStop(paint, stop.id, value / 100));
		}, () => !!this.gradient, percent);
		action(localize('sessions.design.gradientStopAdd', 'Add gradient stop'), () => {
			const added = addCanvasGradientStop(this.gradient!, (this.stop?.position ?? 0) + .1);
			if (!added) return;
			this.edit(added.paint);
			selection.gradientStopId = added.stop.id;
		}, () => !!this.gradient && this.gradient.stops.length < maxGradientStops, () => !!this.gradient);
		action(localize('sessions.design.gradientStopRemove', 'Remove gradient stop'), () => {
			this.edit({ ...this.gradient!, stops: this.gradient!.stops.filter(stop => stop.id !== this.stop?.id) });
			selection.gradientStopId = undefined;
		}, () => !!this.gradient && this.gradient.stops.length > 2, () => !!this.gradient);
		action(localize('sessions.design.gradientReverse', 'Reverse gradient'), () => {
			this.edit({ ...this.gradient!, stops: this.gradient!.stops.map(stop => ({ ...stop, position: 1 - stop.position })).reverse() });
		}, () => !!this.gradient, () => !!this.gradient);
		for (const [index, labels] of [
			[0, [localize('sessions.design.gradientStartX', 'Gradient start X (%)'), localize('sessions.design.gradientStartY', 'Gradient start Y (%)')]],
			[1, [localize('sessions.design.gradientEndX', 'Gradient end X (%)'), localize('sessions.design.gradientEndY', 'Gradient end Y (%)')]],
			[2, [localize('sessions.design.gradientAxisX', 'Gradient axis X (%)'), localize('sessions.design.gradientAxisY', 'Gradient axis Y (%)')]]
		] as const) {
			for (const [axis, label] of [['x', labels[0]], ['y', labels[1]]] as const) {
				number(label, () => this.gradient ? this.gradient.handles[index][axis] * 100 : undefined, value => {
					const paint = this.gradient;
					if (!paint) return;
					const next = moveCanvasGradientHandle(paint, index, { ...paint.handles[index], [axis]: value / 100 });
					if (next) this.edit(next);
				}, () => !!this.gradient, { min: -1000000, max: 1000000, digits: 4 });
			}
		}
		action(localize('sessions.design.gradientEdit', 'Edit gradient on canvas'), () => {
			selection.editingGradient = !selection.editingGradient;
			selection.editingBlur = false;
			selection.paintId = this.paint?.id;
			selection.editingVector = selection.editingWidth = false;
			editor.focus();
		}, () => !!this.gradient, () => !!this.gradient, () => selection.editingGradient);
	}
	private typeLabel(type: CanvasPaint['type']): string {
		return ({
			solid: localize('sessions.design.paintSolid', 'Solid'),
			linear: localize('sessions.design.paintLinear', 'Linear gradient'),
			radial: localize('sessions.design.paintRadial', 'Radial gradient'),
			angular: localize('sessions.design.paintAngular', 'Angular gradient'),
			diamond: localize('sessions.design.paintDiamond', 'Diamond gradient')
		})[type];
	}
	private get shape() {
		return this.editor.selection.singleShape;
	}
	private get editable(): boolean {
		return !!this.shape && !this.editor.workingCopy.isBusy && !this.editor.commands.components.isInstanceChild(this.shape.id);
	}
	private get canFill(): boolean {
		return !!this.shape && (this.shape.kind !== 'group' || !!this.shape.booleanOperation) && this.shape.kind !== 'image';
	}
	private get paints(): readonly CanvasPaint[] {
		return this.shape ? canvasPaints(this.shape) : [];
	}
	public get paint(): CanvasPaint | undefined {
		return this.shape && getCanvasPaint(this.shape, this.editor.selection.paintId);
	}
	private get gradient() {
		const paint = this.paint;
		return paint?.type === 'solid' ? undefined : paint;
	}
	private get stop() {
		const paint = this.gradient;
		return paint && getCanvasGradientStop(paint, this.editor.selection.gradientStopId);
	}
	public get color(): string {
		return this.paint?.type === 'solid' ? this.paint.color : this.stop?.color ?? this.shape?.fill ?? '#808080';
	}
	private setPaints(fills: readonly CanvasPaint[]): void {
		const shape = this.shape;
		if (shape) {
			this.editor.commands.updateShape({ ...shape, fills });
		}
	}
	private edit(paint: CanvasPaint): void {
		const shape = this.shape;
		if (shape) this.editor.commands.updateShape(withCanvasPaint(shape, paint));
	}
	public update(): void {
		if (!this.gradient) {
			this.editor.selection.editingGradient = false;
		}
		for (const update of this.updates) {
			update();
		}
	}
}
