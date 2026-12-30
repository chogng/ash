import type { ICanvasEditor } from '../canvasEditorBrowser.js';
import { bindPropertyFields } from './canvasPropertyFields.js';
import { canvasPathEndpoints } from '../../common/model/canvasVectorStroke.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { loadCanvasVectorGeometry, offsetCanvasVector } from '../rendering/canvasVectorGeometry.js';
import { flattenCanvasVector } from '../../common/commands/vectorCommands.js';
import type { CanvasWidthPoint } from '../../common/model/canvasDocument.js';
import type { CanvasEndpoint } from '../../common/model/canvasShapes.js';
import { canvasPathEditingContours, canvasPathStrokeContours, fitCanvasPathBounds, isCanvasVector, withCanvasPathContours, type CanvasPath } from '../../common/model/canvasVector.js';
import { canvasWidthPointAt, supportsCanvasVariableWidth } from '../../common/model/canvasVariableWidth.js';
import { withCanvasVectorNetwork } from '../../common/model/canvasVectorNetwork.js';

/** Appearance values belong to the document. Offset previews belong to this view until confirmation. */
export class VectorAppearanceWidget extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly updates: (() => void)[] = [];
	private readonly message: HTMLElement;
	private running = false;
	private offset: { source: CanvasPath; version: string; result: CanvasPath; amount: number; join: 'miter' | 'round'; } | undefined;
	constructor(private readonly editor: ICanvasEditor) {
		super();
		const { ownerDocument: document, selection, commands } = editor;
		this.domNode = h(document, 'div', { className: 'ash-design-property-fields ash-design-property-wide' });
		const fields = bindPropertyFields(this._store, this.domNode, this.updates, () => this.editable, () => editor.renderShapes());
		const number = (label: string, value: () => number | undefined, change: (value: number) => void, available: () => boolean, min = 0, max?: number) => {
			const input = fields.number(label, value, change, available, { min, max, digits: 3 });
			this._register(addDisposableListener(input, 'keydown', event => {
				if (event.isComposing || !this.editable || !available() || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
				const current = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : value() ?? 0;
				const next = current + (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1);
				input.value = String(Math.max(min, Math.min(max ?? Infinity, next)));
				change(input.valueAsNumber);
				editor.renderShapes();
				event.preventDefault();
				event.stopPropagation();
			}));
			return input;
		};
		number(localize('sessions.design.nodeRadius', 'Node corner radius'), () => {
			const nodes = this.path ? canvasPathEditingContours(this.path).flatMap((contour, ci) => contour.nodes.filter((_, i) => !selection.editingVector || ci === selection.contourIndex && selection.nodeIndices.has(i))) : [];
			const values = new Set(nodes.map(node => node.cornerRadius ?? 0)); return values.size === 1 ? [...values][0] : undefined;
		}, radius => {
			const path = this.path; if (!path) { return; }
			const selected = (ci: number, i: number) => !selection.editingVector || ci === selection.contourIndex && selection.nodeIndices.has(i);
			if (path.network) { commands.vector.update(withCanvasVectorNetwork(path, { ...path.network, vertices: path.network.vertices.map((node, i) => selected(0, i) ? { ...node, cornerRadius: radius } : node) })); }
			else { commands.vector.update(withCanvasPathContours(path, canvasPathEditingContours(path).map((contour, ci) => ({ ...contour, nodes: contour.nodes.map((node, i) => selected(ci, i) ? { ...node, cornerRadius: radius } : node) })))); }
		}, () => !!this.path && !this.offset);
		number(localize('sessions.design.cornerSmoothing', 'Corner smoothing (%)'), () => (this.path?.cornerSmoothing ?? 0) * 100, value => { if (this.path) { commands.vector.update({ ...this.path, cornerSmoothing: value / 100 }); } }, () => !!this.path && !this.offset, 0, 100);
		const { select } = fields;
		select(localize('sessions.design.strokeAlignment', 'Stroke alignment'), [['center', localize('sessions.design.strokeCenter', 'Center')], ['inside', localize('sessions.design.strokeInside', 'Inside')], ['outside', localize('sessions.design.strokeOutside', 'Outside')]], () => this.path?.widthPoints?.length ? 'center' : this.path?.strokeAlignment ?? 'center', value => { if (this.path) { commands.vector.update({ ...this.path, strokeAlignment: value as 'center' | 'inside' | 'outside' }); } }, () => !!this.path && !this.offset, () => !!this.path && !this.path.widthPoints?.length && canvasPathStrokeContours(this.path).some(contour => contour.closed));
		const endpointOptions: readonly (readonly [CanvasEndpoint, string])[] = [
			['butt', localize('sessions.design.endpointNone', 'None')], ['round', localize('sessions.design.vectorRound', 'Round')], ['square', localize('sessions.design.vectorSquare', 'Square')],
			['line-arrow', localize('sessions.design.endpointLine', 'Line arrow')], ['triangle-arrow', localize('sessions.design.endpointTriangle', 'Triangle arrow')], ['reverse-triangle', localize('sessions.design.endpointReverse', 'Reverse triangle')], ['diamond-arrow', localize('sessions.design.endpointDiamond', 'Diamond arrow')], ['circle-arrow', localize('sessions.design.endpointCircle', 'Circle arrow')],
		];
		const endpoints = () => this.path ? canvasPathEndpoints(this.path) : [];
		const selectedEnds = () => endpoints().filter(end => !selection.editingVector || end.contour === selection.contourIndex && selection.nodeIndices.has(end.index));
		for (const [index, label] of [[0, localize('sessions.design.endpointStart', 'Start endpoint')], [1, localize('sessions.design.endpointEnd', 'End endpoint')]] as const) {
			select(label, endpointOptions, () => endpoints()[index]?.style ?? 'butt', value => { if (this.path) { commands.vector.setEndpoints(this.path, [endpoints()[index]], value as CanvasEndpoint); } }, () => !this.offset && !selection.editingVector && endpoints().length === 2);
		}
		select(localize('sessions.design.endpointStyle', 'Endpoint style'), endpointOptions, () => { const styles = new Set(selectedEnds().map(end => end.style)); return styles.size === 1 ? [...styles][0] : ''; }, value => { if (this.path) { commands.vector.setEndpoints(this.path, selectedEnds(), value as CanvasEndpoint); } }, () => !this.offset && endpoints().length > 0 && (selection.editingVector || endpoints().length !== 2), () => selectedEnds().length > 0);
		const profile = select(localize('sessions.design.widthProfile', 'Width profile'), [
			['uniform', localize('sessions.design.widthUniform', 'Uniform')],
			['both', localize('sessions.design.widthTaperBoth', 'Taper both ends')],
			['start', localize('sessions.design.widthTaperStart', 'Taper start')],
			['end', localize('sessions.design.widthTaperEnd', 'Taper end')],
			['custom', localize('sessions.design.widthCustom', 'Custom')],
		], () => this.path?.widthPoints?.length ? 'custom' : 'uniform', value => {
			const path = this.path;
			if (!path) return;
			const widthPoints = value === 'uniform' ? undefined : canvasPathStrokeContours(path).flatMap((item, contour) =>
				(item.closed ? [0, .5] : [0, .5, 1]).map(position => ({
					id: generateUuid(), contour, position,
					width: position === .5 || position === 0 && value === 'end' || position === 1 && value === 'start' ? 1 : 0,
				})));
			commands.vector.update({ ...path, widthPoints });
			selection.widthPointIds.clear();
		}, () => !!this.path && !this.offset, () => this.canWidth);
		profile.querySelector<HTMLOptionElement>('option[value="custom"]')!.disabled = true;
		select(localize('sessions.design.widthPoint', 'Width point'),
			() => (this.path?.widthPoints ?? []).map((point, i) => [point.id, String(i + 1)]),
			() => this.widthPoint?.id ?? '', value => selection.selectWidth(value), () => !!this.path?.widthPoints?.length && !this.offset);
		number(localize('sessions.design.widthPosition', 'Width point position (%)'), () => this.widthPoint ? this.widthPoint.position * 100 : undefined, value => this.editWidth({ position: value / 100 }), () => !!this.widthPoint && !this.offset, 0, 100);
		number(localize('sessions.design.widthValue', 'Width at point'), () => this.widthPoint && this.path ? this.widthPoint.width * this.path.strokeWidth : undefined, value => { if (this.path?.strokeWidth) { this.editWidth({ width: value / this.path.strokeWidth }); } }, () => !!this.widthPoint && !this.offset, 0, 10000);
		const amount = number(localize('sessions.design.offsetAmount', 'Offset amount'), () => this.offset?.amount, value => this.previewOffset(value), () => !!this.offset, -10000, 10000);
		const join = select(localize('sessions.design.offsetJoin', 'Offset join'), [
			['miter', localize('sessions.design.vectorSquare', 'Square')],
			['round', localize('sessions.design.vectorRound', 'Round')],
		], () => this.offset?.join ?? 'miter', value => {
			if (this.offset) this.previewOffset(this.offset.amount, value as 'miter' | 'round');
		}, () => !!this.offset);
		for (const input of [amount, join]) {
			this._register(addDisposableListener(input, 'keydown', event => {
				if (event.isComposing || !this.offset) return;
				if (event.key === 'Escape') {
					this.cancel();
					editor.renderShapes();
					editor.focus();
				} else if (event.key === 'Enter') {
					// The number field commits the current value to the preview first.
					if (input !== amount || (amount.checkValidity() && Number.isFinite(amount.valueAsNumber))) this.applyOffset();
				} else return;
				event.preventDefault();
				event.stopPropagation();
			}));
		}
		this.message = h(document, 'div', { className: 'ash-design-property-wide', attributes: { role: 'status', 'aria-live': 'polite' } }); this.domNode.append(this.message);
	}
	private get shape() { return this.editor.selection.singleShape; }
	private get path(): CanvasPath | undefined { const shape = this.shape; return shape?.kind === 'path' ? shape : undefined; }
	private get editable(): boolean { return !this.running && !this.editor.workingCopy.isBusy && !!this.shape && !this.editor.commands.components.isInstanceChild(this.shape.id); }
	private get canWidth(): boolean { return !!this.path?.strokeWidth && supportsCanvasVariableWidth(this.path); }
	private get widthPoint(): CanvasWidthPoint | undefined { return this.path?.widthPoints?.find(point => this.editor.selection.widthPointIds.has(point.id)) ?? this.path?.widthPoints?.[0]; }
	private editWidth(edit: Partial<CanvasWidthPoint>): void {
		const path = this.path, point = this.widthPoint; if (!path || !point || !this.canWidth) { return; }
		this.editor.commands.vector.update({ ...path, widthPoints: path.widthPoints!.map(value => value.id === point.id || this.editor.selection.widthPointIds.has(value.id) ? { ...value, ...edit, slope: 0 } : value) });
	}
	public get preview(): CanvasPath | undefined { return this.offset?.version === this.editor.workingCopy.model.version && this.shape?.id === this.offset.source.id ? this.offset.result : undefined; }
	public cancel(): void { this.offset = undefined; }
	private previewOffset(amount: number, join = this.offset?.join ?? 'miter'): void {
		const state = this.offset; if (!state) { return; }
		try { const contours = amount === 0 ? undefined : offsetCanvasVector(state.source, amount, join); this.offset = { ...state, amount, join, result: contours ? fitCanvasPathBounds(withCanvasPathContours(state.source, contours)) : state.source }; this.message.textContent = contours?.length === 0 ? localize('sessions.design.offsetEmpty', 'This offset removes the path. Apply to confirm, or cancel to keep it.') : ''; }
		catch (error) { this.message.textContent = localize('sessions.design.vectorFailed', 'Could not calculate the vector: {0}', String(error)); }
	}
	private applyOffset(): void {
		const preview = this.preview, state = this.offset; if (!preview || !state || !this.editable) { return; }
		this.cancel();
		if (state.amount !== 0) { if (!preview.nodes.length && !preview.network) { this.editor.commands.removeShapes(new Set([preview.id])); this.editor.selection.set([]); } else { this.editor.commands.vector.update(preview); this.editor.selection.selectNode(0, 0); } }
		this.editor.renderShapes(); this.editor.focus();
	}
	public getActions(): readonly IAction[] {
		const action = (id: string, label: string, enabled: boolean, run: () => unknown): IAction => ({ id: `sessions.design.${id}`, label, tooltip: label, enabled: this.editable && enabled, run: () => { const result = run(); this.editor.renderShapes(); this.editor.focus(); return result; } });
		return [
			action('smoothingIos', localize('sessions.design.smoothingIos', 'iOS smoothing (60%)'), !!this.path && !this.offset, () => { if (this.path) { this.editor.commands.vector.update({ ...this.path, cornerSmoothing: .6 }); } }),
			action('variableWidth', localize('sessions.design.variableWidth', 'Variable width tool'), this.canWidth && !this.offset, () => { this.editor.selection.editingVector = true; this.editor.selection.paintingVector = false; this.editor.selection.editingWidth = !this.editor.selection.editingWidth; }),
			action('widthAdd', localize('sessions.design.widthAdd', 'Add width point'), this.canWidth && !this.offset && (this.path?.widthPoints?.length ?? 0) < 1000, () => { const path = this.path!; const point = { id: generateUuid(), contour: Math.min(this.editor.selection.contourIndex, canvasPathStrokeContours(path).length - 1), position: .5, ...canvasWidthPointAt(path, Math.min(this.editor.selection.contourIndex, canvasPathStrokeContours(path).length - 1), .5) }; this.editor.commands.vector.update({ ...path, widthPoints: [...(path.widthPoints ?? []), point] }); this.editor.selection.selectWidth(point.id); }),
			action('widthRemove', localize('sessions.design.widthRemove', 'Remove width point'), !!this.widthPoint && !this.offset, () => { const id = this.widthPoint!.id; this.editor.commands.vector.update({ ...this.path!, widthPoints: this.path!.widthPoints!.filter(point => point.id !== id && !this.editor.selection.widthPointIds.has(point.id)) }); this.editor.selection.widthPointIds.clear(); }),
			action('vectorOffset', localize('sessions.design.vectorOffset', 'Offset vector'), !!this.shape && isCanvasVector(this.shape) && !this.offset, async () => {
				const shape = this.shape!, version = this.editor.workingCopy.model.version; this.running = true; this.editor.renderShapes();
				try { await loadCanvasVectorGeometry(); if (this.isDisposed || version !== this.editor.workingCopy.model.version || this.shape?.id !== shape.id) { return; } const source = shape.kind === 'path' ? shape : flattenCanvasVector(shape, offsetCanvasVector(shape, 0, 'miter')); this.offset = { source, result: source, version, amount: 0, join: 'miter' }; this.editor.selection.editingWidth = false; this.previewOffset(10); }
				catch (error) { if (!this.isDisposed) { this.message.textContent = localize('sessions.design.vectorFailed', 'Could not calculate the vector: {0}', String(error)); } }
				finally { this.running = false; if (!this.isDisposed) { this.editor.renderShapes(); } }
			}),
			action('offsetApply', localize('sessions.design.offsetApply', 'Apply offset'), !!this.offset, () => this.applyOffset()),
			action('offsetCancel', localize('sessions.design.offsetCancel', 'Cancel offset'), !!this.offset, () => this.cancel()),
		];
	}
	public update(): void { if (!this.canWidth) { this.editor.selection.editingWidth = false; } if (this.offset && !this.preview) { this.cancel(); } for (const update of this.updates) { update(); } }
}
