import { canvasNetworkAdjacency, moveCanvasNetworkHandle, removeCanvasNetworkEdge, withCanvasVectorNetwork, connectCanvasNetwork, canvasNetworkRegions, toCanvasVectorNetwork, simplifyCanvasNetwork } from '../../common/model/canvasVectorNetwork.js';
import type { ICanvasEditor } from '../canvasEditorBrowser.js';
import { bindPropertyFields } from './canvasPropertyFields.js';
import { canvasPathEndpoints, canvasWidthPointAt, supportsCanvasVariableWidth } from '../../common/model/canvasVectorStroke.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { loadCanvasVectorGeometry, offsetCanvasVector, intersectCanvasPath, getCanvasVectorContours } from '../rendering/canvasVectorGeometry.js';
import { flattenCanvasVector } from '../../common/commands/vectorCommands.js';
import type { CanvasWidthPoint, CanvasShape } from '../../common/model/canvasDocument.js';
import type { CanvasEndpoint } from '../../common/model/canvasShapes.js';
import { moveCanvasPathNode, canvasNodeOffset, canvasPathEditingContours, canvasPathStrokeContours, fitCanvasPathBounds, isCanvasVector, withCanvasPathContours, type CanvasPath, canvasPathContours, canvasPathFillContours } from '../../common/model/canvasVector.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { importCanvasOutlineFont, outlineCanvasText } from '../rendering/canvasTextOutlines.js';
import { clearCanvasTextMeasurements } from '../rendering/canvasTextRendering.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { canvasBooleanOperations, canvasVectorFlatten, canvasVectorOutline } from '../canvasEditorActions.js';

type VectorPreview = {
	readonly source: CanvasPath;
	readonly result: CanvasPath;
	readonly isCurrent: () => boolean;
	readonly amount: number;
} & ({ readonly kind: 'offset'; readonly join: 'miter' | 'round'; }
	| { readonly kind: 'simplify'; readonly network: ReturnType<typeof toCanvasVectorNetwork>; });

/** Accessible controls and context actions share availability and the same document commands. */
export class VectorPropertiesWidget extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly fields: HTMLElement;
	private readonly message: HTMLElement;
	private readonly buttons = new Map<string, Button>();
	private readonly updates: (() => void)[] = [];
	private running = false;
	private edgeIndex = 0;
	private regionIndex = 0;
	private pending?: VectorPreview;

	constructor(
		private readonly editor: ICanvasEditor,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const { ownerDocument: document, selection, commands } = editor;
		this.domNode = h(document, 'details', { className: 'ash-design-property-section ash-design-vector-properties', properties: { open: true } }, h(document, 'summary', { className: 'ash-design-property-disclosure' }, localize('sessions.design.vectorTools', 'Vector tools')));
		const content = h(document, 'div', { className: 'ash-design-property-fields' }); this.domNode.append(content);
		for (const action of this.getActions()) {
			const button = this._register(new Button(content, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: action.label,
			})); this.buttons.set(action.id, button);
			this._register(button.onDidClick(() => { const current = this.getActions().find(item => item.id === action.id); if (current?.enabled) { void current.run(); } }));
		}
		const simplifyLabel = localize('sessions.design.vectorSimplification', 'Simplification');
		const simplifyInput = h(document, 'input', { properties: { type: 'range', min: '0', max: '100', step: '1' }, attributes: { 'aria-label': simplifyLabel } });
		const simplifyCount = h(document, 'span', { attributes: { role: 'status', 'aria-live': 'polite' } });
		const simplifyFields = h(document, 'label', { className: 'ash-design-property-wide' }, simplifyLabel, simplifyInput, simplifyCount); content.append(simplifyFields);
		this._register(addDisposableListener(simplifyInput, 'input', () => {
			if (this.pending?.kind !== 'simplify' || !this.canEdit() || !Number.isFinite(simplifyInput.valueAsNumber)) { return; }
			this.previewSimplification(Math.max(0, Math.min(100, simplifyInput.valueAsNumber))); editor.renderShapes();
		}));
		this.bindPreviewKeys(simplifyInput);
		this.updates.push(() => {
			const preview = this.pending;
			simplifyFields.hidden = preview?.kind !== 'simplify';
			if (preview?.kind !== 'simplify') return;
			simplifyInput.value = String(preview.amount);
			simplifyInput.setAttribute('aria-valuetext', localize('sessions.design.vectorSimplificationValue', '{0} percent', preview.amount));
			simplifyCount.textContent = localize('sessions.design.vectorSimplificationCount', '{0} → {1} points', toCanvasVectorNetwork(preview.source).vertices.length, toCanvasVectorNetwork(preview.result).vertices.length);
		});
		const fontFile = h(document, 'input', { properties: { type: 'file', accept: '.ttf,.otf,.ttc', hidden: true }, attributes: { 'aria-label': localize('sessions.design.outlineFontFile', 'Font file for outlines') } }); content.append(fontFile);
		const fontButton = this._register(new Button(content, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('sessions.design.outlineLoadFont', 'Load font for outlines'),
		}));
		this._register(fontButton.onDidClick(() => fontFile.click()));
		this._register(addDisposableListener(fontFile, 'change', async () => {
			const file = fontFile.files?.[0]; if (!file) { return; }
			try { await importCanvasOutlineFont(file); if (!this.isDisposed) { clearCanvasTextMeasurements(); this.message.textContent = localize('sessions.design.outlineFontLoaded', 'Font loaded. You can now convert matching text to outlines.'); editor.renderShapes(); } }
			catch (error) { if (!this.isDisposed) { this.message.textContent = String(error); } }
			finally { fontFile.value = ''; }
		}));
		this.updates.push(() => { fontButton.element.hidden = !this.selected.some(shape => shape.kind === 'text'); fontButton.enabled = this.editable; });
		this.fields = h(document, 'div', { className: 'ash-design-property-fields ash-design-property-wide' }); content.append(this.fields);
		const { select, index, action, color } = bindPropertyFields(this._store, this.fields, this.updates, () => this.editable, () => editor.renderShapes());
		index(localize('sessions.design.vectorContour', 'Contour'), () => this.contours.length,
			() => selection.contourIndex, value => selection.selectNode(value, 0));
		select(localize('sessions.design.vectorMirroring', 'Handle mirroring'), [['none', localize('sessions.design.vectorIndependent', 'None')], ['angle', localize('sessions.design.vectorAngle', 'Angle')], ['angle-length', localize('sessions.design.vectorAngleLength', 'Angle and length')]], () => this.path ? canvasPathEditingContours(this.path)[selection.contourIndex]?.nodes[selection.nodeIndex]?.mirroring ?? 'none' : 'none', value => { if (this.path) { commands.vector.setMirroring(this.path, selection.contourIndex, selection.nodeIndices, value); } });
		select(localize('sessions.design.vectorFillRule', 'Fill rule'), [['nonzero', localize('sessions.design.vectorNonzero', 'Nonzero')], ['evenodd', localize('sessions.design.vectorEvenOdd', 'Even odd')]], () => this.path?.fillRule ?? 'nonzero', value => { if (this.path) { commands.updateShape({ ...this.path, fillRule: value }); } });
		select(localize('sessions.design.vectorCap', 'Stroke cap'), [['butt', localize('sessions.design.vectorButt', 'Butt')], ['round', localize('sessions.design.vectorRound', 'Round')], ['square', localize('sessions.design.vectorSquare', 'Square')]], () => this.path?.strokeCap ?? 'butt', value => { if (this.path) { commands.vector.setEndpoints({ ...this.path, strokeCap: value }, canvasPathEndpoints(this.path), undefined); } });
		select(localize('sessions.design.vectorJoin', 'Stroke join'), [['miter', localize('sessions.design.vectorMiter', 'Miter')], ['round', localize('sessions.design.vectorRound', 'Round')], ['bevel', localize('sessions.design.vectorBevel', 'Bevel')]], () => this.path?.strokeJoin ?? 'miter', value => { if (this.path) { commands.updateShape({ ...this.path, strokeJoin: value }); } });
		color(instantiation, {
			value: localize('sessions.design.vectorStroke', 'Stroke color'),
			opacity: localize('sessions.design.strokeOpacity', 'Stroke opacity (%)'),
		}, () => this.path && { value: this.path.stroke ?? this.path.fill, id: this.path.id },
			stroke => { if (this.path) commands.updateShape({ ...this.path, stroke }); });
		action(localize('sessions.design.strokeReset', 'Use fill color for stroke'), () => {
			if (this.path) commands.updateShape({ ...this.path, stroke: undefined });
		}, () => this.path?.stroke !== undefined);
		const dash = h(document, 'input', { attributes: { 'aria-label': localize('sessions.design.vectorDash', 'Dash pattern') } });
		this.fields.append(h(document, 'label', { className: 'ash-design-property-wide' }, localize('sessions.design.vectorDash', 'Dash pattern'), dash));
		this._register(addDisposableListener(dash, 'change', () => {
			if (!this.path || !this.editable) { return; }
			const values = dash.value.trim().split(/[\s,]+/u).map(Number);
			const valid = !dash.value.trim() || values.length <= 32 && values.every(value => Number.isFinite(value) && value >= .01);
			dash.setCustomValidity(valid ? '' : localize('sessions.design.vectorInvalidStyle', 'Enter positive dash lengths.')); if (!valid) { dash.reportValidity(); return; }
			commands.updateShape({ ...this.path, dashArray: dash.value.trim() ? values : undefined, ...(dash.value.trim() ? { widthPoints: undefined } : {}) });
		}));
		this.updates.push(() => { dash.value = this.path?.dashArray?.join(' ') ?? ''; dash.disabled = !this.editable; });
		select(localize('sessions.design.networkEdge', 'Network segment'),
			() => (this.path?.network?.edges ?? []).map((edge, i) => [String(i), localize('sessions.design.networkEdgeLabel', '{0}: {1} → {2}', i + 1, edge.start + 1, edge.end + 1)]),
			() => String(this.edgeIndex), value => { this.edgeIndex = Number(value); }, () => !!this.path?.network);
		const networkFields = h(document, 'div', { className: 'ash-design-property-fields ash-design-property-wide' });
		content.append(networkFields);
		const fields = bindPropertyFields(this._store, networkFields, this.updates, () => this.editable, () => editor.renderShapes(), 'paired');
		for (const [point, axis, label] of [
			['outgoing', 'x', localize('sessions.design.networkStartX', 'Segment start handle X')], ['outgoing', 'y', localize('sessions.design.networkStartY', 'Segment start handle Y')],
			['incoming', 'x', localize('sessions.design.networkEndX', 'Segment end handle X')], ['incoming', 'y', localize('sessions.design.networkEndY', 'Segment end handle Y')],
		] as const) {
			const size = (path: CanvasPath) => axis === 'x' ? path.width : path.height;
			fields.number(label, () => {
				const path = this.path;
				return path && (path.network?.edges[this.edgeIndex]?.[point][axis] ?? 0) * size(path);
			}, value => {
				const path = this.path, network = path?.network;
				if (!path || !network || !size(path)) return;
				const target = { ...network.edges[this.edgeIndex][point], [axis]: value / size(path) };
				commands.vector.update(withCanvasVectorNetwork(path, moveCanvasNetworkHandle(network, this.edgeIndex, point, target, path.width, path.height)));
			});
		}
		const regions = () => this.path?.network ? canvasNetworkRegions(this.path.network) : [];
		const region = () => regions()[this.regionIndex];
		const hasRegion = () => !!region();
		fields.index(localize('sessions.design.networkRegion', 'Fill region'), () => regions().length,
			() => this.regionIndex, value => { this.regionIndex = value; }, hasRegion);
		fields.checkbox(localize('sessions.design.networkRegionFilled', 'Region filled'), () => region()?.filled ?? false, filled => {
			if (this.path && hasRegion()) commands.vector.setRegionFilled(this.path, region().key, filled);
		}, undefined, hasRegion);
		fields.checkbox(localize('sessions.design.networkPaint', 'Paint regions'), () => selection.paintingVector, paint => {
			selection.paintingVector = paint;
			selection.editingVector = true;
			editor.focus();
		});
		fields.color(instantiation, {
			value: localize('sessions.design.networkRegionColor', 'Region color'),
			opacity: localize('sessions.design.regionOpacity', 'Region opacity (%)'),
		}, () => {
			const key = region()?.key;
			return this.path && { value: this.path.network?.regionFills?.[key] ?? this.path.fill, id: `${this.path.id}:${key}` };
		}, value => {
			const path = this.path, network = path?.network;
			if (!path || !network) return;
			const regionFills = { ...network.regionFills, [region().key]: value };
			commands.vector.update(withCanvasVectorNetwork(path, { ...network, regionFills }));
		}, hasRegion);
		fields.action(localize('sessions.design.regionReset', 'Use path color for region'), () => {
			const path = this.path, network = path?.network;
			if (!path || !network) return;
			const regionFills = { ...network.regionFills };
			delete regionFills[region().key];
			commands.vector.update(withCanvasVectorNetwork(path, { ...network, regionFills }));
		}, () => hasRegion() && !!this.path?.network?.regionFills?.[region().key]);
		this.updates.unshift(() => {
			const network = this.path?.network;
			networkFields.hidden = !network;
			this.edgeIndex = Math.min(this.edgeIndex, Math.max(0, (network?.edges.length ?? 1) - 1));
			this.regionIndex = Math.min(this.regionIndex, Math.max(0, regions().length - 1));
		});
		this.addStrokeFields(content);
		this.message = h(document, 'div', { className: 'ash-design-property-wide', attributes: { role: 'status', 'aria-live': 'polite' } }); content.append(this.message);
	}

	private get contours() {
		return this.path ? canvasPathEditingContours(this.path) : [];
	}

	public addNodeFields(parent: HTMLElement): void {
		const { editor } = this;
		const { selection, commands } = editor;
		const contour = () => this.contours[selection.contourIndex];
		const editable = () => this.editable && !!this.path;
		const refresh = () => editor.renderShapes();
		const fields = bindPropertyFields(this._store, parent, this.updates, editable, refresh);
		fields.index(localize('sessions.design.node', 'Path node'), () => contour()?.nodes.length ?? 0, () => selection.nodeIndex,
			value => selection.selectNode(selection.contourIndex, value));
		const closed = fields.checkbox(localize('sessions.design.closed', 'Closed path'), () => !!contour()?.closed, value => {
			if (this.path) commands.vector.editContour(this.path, selection.contourIndex, item => ({ ...item, closed: value }));
		}, undefined, () => !this.path?.network);
		closed.parentElement!.classList.add('ash-design-property-toggle');
		const { number } = bindPropertyFields(this._store, parent, this.updates, editable, refresh, 'paired');
		for (const [point, axis, label] of [
			['anchor', 'x', localize('sessions.design.anchorX', 'Anchor X')], ['anchor', 'y', localize('sessions.design.anchorY', 'Anchor Y')],
			['incoming', 'x', localize('sessions.design.incomingX', 'Incoming handle X')], ['incoming', 'y', localize('sessions.design.incomingY', 'Incoming handle Y')],
			['outgoing', 'x', localize('sessions.design.outgoingX', 'Outgoing handle X')], ['outgoing', 'y', localize('sessions.design.outgoingY', 'Outgoing handle Y')],
		] as const) {
			const size = axis === 'x' ? 'width' : 'height';
			number(label, () => {
				const node = contour()?.nodes[selection.nodeIndex];
				return node && this.path && (point === 'anchor' ? node : node[point])[axis] * this.path[size];
			}, value => {
				const path = this.path;
				if (!path) return;
				commands.vector.editContour(path, selection.contourIndex, item => ({
					...item, nodes: item.nodes.map((node, i) => i === selection.nodeIndex
						? moveCanvasPathNode(node, point, { ...(point === 'anchor' ? node : node[point]), [axis]: value / path[size] }, path.width, path.height)
						: node),
				}));
			}, undefined, { enabled: () => point === 'anchor' || !this.path?.network });
		}
	}

	private addStrokeFields(parent: HTMLElement): void {
		const { editor } = this;
		const { ownerDocument: document, selection, commands } = editor;
		const container = h(document, 'div', { className: 'ash-design-property-fields ash-design-property-wide' });
		parent.append(container);
		const { number, select } = bindPropertyFields(this._store, container, this.updates, () => this.canEdit() && !!this.shape, () => editor.renderShapes());
		const numeric = { digits: 3, nudge: true };
		number(localize('sessions.design.nodeRadius', 'Node corner radius'), () => {
			const nodes = this.path ? canvasPathEditingContours(this.path).flatMap((contour, ci) => contour.nodes.filter((_, i) => !selection.editingVector || ci === selection.contourIndex && selection.nodeIndices.has(i))) : [];
			const values = new Set(nodes.map(node => node.cornerRadius ?? 0)); return values.size === 1 ? [...values][0] : undefined;
		}, radius => {
			const path = this.path; if (!path) { return; }
			const selected = (ci: number, i: number) => !selection.editingVector || ci === selection.contourIndex && selection.nodeIndices.has(i);
			if (path.network) { commands.vector.update(withCanvasVectorNetwork(path, { ...path.network, vertices: path.network.vertices.map((node, i) => selected(0, i) ? { ...node, cornerRadius: radius } : node) })); }
			else { commands.vector.update(withCanvasPathContours(path, canvasPathEditingContours(path).map((contour, ci) => ({ ...contour, nodes: contour.nodes.map((node, i) => selected(ci, i) ? { ...node, cornerRadius: radius } : node) })))); }
		}, () => !!this.path && !this.pending, { ...numeric, min: 0 });
		number(localize('sessions.design.cornerSmoothing', 'Corner smoothing (%)'), () => (this.path?.cornerSmoothing ?? 0) * 100, value => { if (this.path) { commands.vector.update({ ...this.path, cornerSmoothing: value / 100 }); } }, () => !!this.path && !this.pending, { ...numeric, min: 0, max: 100 });
		select(localize('sessions.design.strokeAlignment', 'Stroke alignment'), [['center', localize('sessions.design.strokeCenter', 'Center')], ['inside', localize('sessions.design.strokeInside', 'Inside')], ['outside', localize('sessions.design.strokeOutside', 'Outside')]], () => this.path?.widthPoints?.length ? 'center' : this.path?.strokeAlignment ?? 'center', value => { if (this.path) { commands.vector.update({ ...this.path, strokeAlignment: value }); } }, () => !!this.path && !this.pending, () => !!this.path && !this.path.widthPoints?.length && canvasPathStrokeContours(this.path).some(contour => contour.closed));
		const endpointOptions: readonly (readonly [CanvasEndpoint, string])[] = [
			['butt', localize('sessions.design.endpointNone', 'None')], ['round', localize('sessions.design.vectorRound', 'Round')], ['square', localize('sessions.design.vectorSquare', 'Square')],
			['line-arrow', localize('sessions.design.endpointLine', 'Line arrow')], ['triangle-arrow', localize('sessions.design.endpointTriangle', 'Triangle arrow')], ['reverse-triangle', localize('sessions.design.endpointReverse', 'Reverse triangle')], ['diamond-arrow', localize('sessions.design.endpointDiamond', 'Diamond arrow')], ['circle-arrow', localize('sessions.design.endpointCircle', 'Circle arrow')],
		];
		const endpoints = () => this.path ? canvasPathEndpoints(this.path) : [];
		const selectedEnds = () => endpoints().filter(end => !selection.editingVector || end.contour === selection.contourIndex && selection.nodeIndices.has(end.index));
		for (const [index, label] of [[0, localize('sessions.design.endpointStart', 'Start endpoint')], [1, localize('sessions.design.endpointEnd', 'End endpoint')]] as const) {
			select(label, endpointOptions, () => endpoints()[index]?.style ?? 'butt', value => { if (this.path) { commands.vector.setEndpoints(this.path, [endpoints()[index]], value); } }, () => !this.pending && !selection.editingVector && endpoints().length === 2);
		}
		select(localize('sessions.design.endpointStyle', 'Endpoint style'), endpointOptions, () => { const styles = new Set(selectedEnds().map(end => end.style)); return styles.size === 1 ? [...styles][0] : ''; }, value => { if (this.path) { commands.vector.setEndpoints(this.path, selectedEnds(), value); } }, () => !this.pending && endpoints().length > 0 && (selection.editingVector || endpoints().length !== 2), () => selectedEnds().length > 0);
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
		}, () => !!this.path && !this.pending, () => this.canWidth);
		profile.querySelector<HTMLOptionElement>('option[value="custom"]')!.disabled = true;
		select(localize('sessions.design.widthPoint', 'Width point'),
			() => (this.path?.widthPoints ?? []).map((point, i) => [point.id, String(i + 1)]),
			() => this.widthPoint?.id ?? '', value => selection.selectWidth(value), () => !!this.path?.widthPoints?.length && !this.pending);
		number(localize('sessions.design.widthPosition', 'Width point position (%)'), () => this.widthPoint ? this.widthPoint.position * 100 : undefined, value => this.editWidth({ position: value / 100 }), () => !!this.widthPoint && !this.pending, { ...numeric, min: 0, max: 100 });
		number(localize('sessions.design.widthValue', 'Width at point'), () => this.widthPoint && this.path ? this.widthPoint.width * this.path.strokeWidth : undefined, value => { if (this.path?.strokeWidth) { this.editWidth({ width: value / this.path.strokeWidth }); } }, () => !!this.widthPoint && !this.pending, { ...numeric, min: 0, max: 10000 });
		const amount = number(localize('sessions.design.offsetAmount', 'Offset amount'), () => this.pending?.amount, value => this.previewOffset(value), () => this.pending?.kind === 'offset', { ...numeric, min: -10000, max: 10000 });
		const join = select(localize('sessions.design.offsetJoin', 'Offset join'), [
			['miter', localize('sessions.design.vectorSquare', 'Square')],
			['round', localize('sessions.design.vectorRound', 'Round')],
		], () => this.pending?.kind === 'offset' ? this.pending.join : 'miter', value => {
			if (this.pending?.kind === 'offset') this.previewOffset(this.pending.amount, value);
		}, () => this.pending?.kind === 'offset');
		this.bindPreviewKeys(amount);
		this.bindPreviewKeys(join);
	}

	private bindPreviewKeys(input: HTMLInputElement | HTMLSelectElement): void {
		this._register(addDisposableListener(input, 'keydown', event => {
			if (event.isComposing || !this.pending) return;
			if (event.key === 'Escape') {
				this.cancel();
				this.editor.renderShapes();
				this.editor.focus();
			} else if (event.key === 'Enter') {
				// A number field commits the value to its preview before accepting it.
				if (input.type !== 'number' || (input.checkValidity() && input.value)) this.applyPreview();
			} else return;
			event.preventDefault();
			event.stopPropagation();
		}));
	}

	private get canWidth(): boolean { return !!this.path?.strokeWidth && supportsCanvasVariableWidth(this.path); }
	private get widthPoint(): CanvasWidthPoint | undefined { return this.path?.widthPoints?.find(point => this.editor.selection.widthPointIds.has(point.id)) ?? this.path?.widthPoints?.[0]; }
	private editWidth(edit: Partial<CanvasWidthPoint>): void {
		const path = this.path, point = this.widthPoint; if (!path || !point || !this.canWidth) { return; }
		this.editor.commands.vector.update({ ...path, widthPoints: path.widthPoints!.map(value => value.id === point.id || this.editor.selection.widthPointIds.has(value.id) ? { ...value, ...edit, slope: 0 } : value) });
	}

	private get selected(): readonly CanvasShape[] { return this.editor.selection.shapes; }
	private get shape(): CanvasShape | undefined { return this.editor.selection.singleShape; }
	private get path(): CanvasPath | undefined { const shape = this.shape; return shape?.kind === 'path' ? shape : undefined; }
	private canEdit(selected = this.selected): boolean {
		return !this.running && !this.editor.workingCopy.isBusy && selected.every(shape => !this.editor.commands.components.isInstanceChild(shape.id));
	}
	private get editable(): boolean { return !this.pending && this.canEdit(); }

	public get preview(): CanvasPath | undefined {
		const state = this.pending;
		return state?.isCurrent() ? state.result : undefined;
	}

	public cancel(): void {
		if (this.pending) this.message.textContent = '';
		this.pending = undefined;
	}

	private previewOffset(amount: number, join?: 'miter' | 'round'): void {
		const state = this.pending;
		if (state?.kind !== 'offset') return;
		join ??= state.join;
		try {
			const contours = amount === 0 ? undefined : offsetCanvasVector(state.source, amount, join);
			const result = contours ? fitCanvasPathBounds(withCanvasPathContours(state.source, contours)) : state.source;
			this.pending = { ...state, amount, join, result };
			this.message.textContent = contours?.length === 0 ? localize('sessions.design.offsetEmpty', 'This offset removes the path. Apply to confirm, or cancel to keep it.') : '';
		} catch (error) {
			this.showError(error);
		}
	}

	private previewSimplification(amount: number): void {
		const state = this.pending;
		if (state?.kind !== 'simplify') return;
		const { source, network } = state;
		const result = simplifyCanvasNetwork(network, source.width, source.height, amount / 20);
		this.pending = { ...state, amount, result: result.network === network ? source : withCanvasVectorNetwork(source, result.network) };
	}

	public applyPreview(): boolean {
		const preview = this.preview, state = this.pending;
		if (!preview || !state || !this.canEdit()) return false;
		this.cancel();
		if (preview !== state.source) {
			if (!preview.nodes.length && !preview.network) {
				this.editor.commands.removeShapes(new Set([preview.id]));
				this.editor.selection.set([]);
			} else {
				this.editor.commands.vector.update(preview);
				this.editor.selection.selectNode(0, 0);
			}
		}
		this.editor.renderShapes();
		this.editor.focus();
		return true;
	}

	public getActions(contextMenu = false): readonly IAction[] {
		const { selection, commands } = this.editor;
		const current = contextMenu ? this.editor.captureSelection() : undefined;
		const selected = this.selected, shape = this.shape, path = this.path;
		const editable = this.canEdit(selected);
		const canCombine = commands.canCombine(selection.ids);
		const hasText = selected.some(shape => shape.kind === 'text');
		const canFlattenText = hasText && selected.every(shape => shape.kind === 'text' || isCanvasVector(shape)) && (selected.length === 1 || commands.canGroup(selection.ids));
		const action = (id: string, label: string, enabled: boolean, run: () => unknown, mode?: VectorPreview['kind']): IAction => ({
			id: `sessions.design.${id}`, label, tooltip: label, enabled: editable && enabled && this.pending?.kind === mode,
			run: () => {
				if (!enabled || this.pending?.kind !== mode || !this.canEdit() || current && !current()) return;
				try {
					const result = run();
					this.editor.focus();
					return result;
				} catch (error) {
					this.showError(error);
					return undefined;
				}
			},
		});
		const cancel = () => { this.cancel(); this.editor.renderShapes(); };
		return [
			action('smoothingIos', localize('sessions.design.smoothingIos', 'iOS smoothing (60%)'), !!path, () => {
				if (path) commands.vector.update({ ...path, cornerSmoothing: .6 });
			}),
			action('variableWidth', localize('sessions.design.variableWidth', 'Variable width tool'), this.canWidth, () => {
				selection.editingVector = true;
				selection.paintingVector = false;
				selection.editingWidth = !selection.editingWidth;
				this.editor.renderShapes();
			}),
			action('widthAdd', localize('sessions.design.widthAdd', 'Add width point'), this.canWidth && (path?.widthPoints?.length ?? 0) < 1000, () => {
				if (!path) return;
				const contour = Math.min(selection.contourIndex, canvasPathStrokeContours(path).length - 1);
				const point = { id: generateUuid(), contour, position: .5, ...canvasWidthPointAt(path, contour, .5) };
				commands.vector.update({ ...path, widthPoints: [...(path.widthPoints ?? []), point] });
				selection.selectWidth(point.id);
				this.editor.renderShapes();
			}),
			action('widthRemove', localize('sessions.design.widthRemove', 'Remove width point'), !!this.widthPoint, () => {
				const id = this.widthPoint?.id;
				if (!path || !id) return;
				commands.vector.update({ ...path, widthPoints: path.widthPoints?.filter(point => point.id !== id && !selection.widthPointIds.has(point.id)) });
				selection.widthPointIds.clear();
				this.editor.renderShapes();
			}),
			action('vectorOffset', localize('sessions.design.vectorOffset', 'Offset vector'), !!shape && isCanvasVector(shape), () => this.geometry(() => {
				if (!shape) return;
				const source = shape.kind === 'path' ? shape : flattenCanvasVector(shape, offsetCanvasVector(shape, 0, 'miter'));
				selection.editingWidth = false;
				this.pending = { kind: 'offset', source, result: source, isCurrent: this.editor.captureSelection(), amount: 0, join: 'miter' };
				this.previewOffset(10);
			})),
			action('offsetApply', localize('sessions.design.offsetApply', 'Apply offset'), true, () => this.applyPreview(), 'offset'),
			action('offsetCancel', localize('sessions.design.offsetCancel', 'Cancel offset'), true, cancel, 'offset'),
			action('networkIntersections', localize('sessions.design.networkIntersections', 'Add intersection nodes'), !!path, () => this.geometry(() => {
				if (!path) return;
				const result = intersectCanvasPath(path);
				if (result.changed) {
					const index = canvasNodeOffset(path, selection.contourIndex) + selection.nodeIndex;
					commands.vector.update(withCanvasVectorNetwork(path, result.network));
					selection.selectNode(0, result.vertices.get(index) ?? 0);
				}
				this.message.textContent = result.changed ? localize('sessions.design.networkIntersectionsComplete', 'Crossings now share editable nodes.') : localize('sessions.design.networkNoIntersections', 'No unconnected intersections found.');
			})),
			action('networkMerge', localize('sessions.design.networkMerge', 'Merge selected nodes'), !!path && selection.editingVector && selection.nodeIndices.size > 1, () => { if (path) { const index = commands.vector.mergeNodes(path, selection.contourIndex, selection.nodeIndices); selection.selectNode(0, index); this.editor.renderShapes(); } }),
			action('vectorHeal', localize('sessions.design.vectorHeal', 'Delete and heal'), !!path && selection.editingVector && selection.nodeIndices.size > 0, () => { if (path) { commands.vector.healNodes(path, selection.contourIndex, selection.nodeIndices); selection.selectNode(0, 0); this.editor.renderShapes(); } }),
			action('vectorSimplify', localize('sessions.design.vectorSimplify', 'Simplify vector'), !!path, () => this.geometry(() => {
				if (!path) return;
				const { network } = intersectCanvasPath(path);
				this.pending = {
					kind: 'simplify', source: path, isCurrent: this.editor.captureSelection(), amount: 0, result: path,
					network,
				};
				this.previewSimplification(20);
			})),
			action('vectorSimplifyApply', localize('sessions.design.vectorSimplifyApply', 'Apply simplification'), true, () => this.applyPreview(), 'simplify'),
			action('vectorSimplifyCancel', localize('sessions.design.vectorSimplifyCancel', 'Cancel simplification'), true, cancel, 'simplify'),
			...canvasBooleanOperations.map(([operation, label]) => action(`vector${operation}`, label(), canCombine || (shape?.kind === 'group' && !!shape.booleanOperation), () => this.geometry(() => {
				if (shape?.kind === 'group' && shape.booleanOperation) { commands.updateShape({ ...shape, booleanOperation: operation }); }
				else { const id = commands.group(selection.ids, operation); if (id) { selection.set([id]); } }
			}))),
			action('vectorFlatten', canvasVectorFlatten(), canFlattenText || (!!shape && isCanvasVector(shape)) || canCombine, () => canFlattenText ? this.outlineText(false) : this.geometry(() => { if (!shape) { const id = commands.flatten(selection.ids, getCanvasVectorContours); if (id) { selection.set([id]); selection.editingVector = true; } } else if (shape) { const contours = shape.kind === 'path' && !shape.strokeWidth ? canvasPathFillContours(shape) : getCanvasVectorContours(shape); if (contours.length) { commands.vector.replace(shape, contours); selection.editingVector = true; } else { this.message.textContent = localize('sessions.design.vectorEmpty', 'The result is empty. Move the original layers to change the overlap.'); } } })),
			action('vectorOutline', canvasVectorOutline(), (hasText && selected.every(shape => shape.kind === 'text')) || !!path?.strokeWidth, () => hasText ? this.outlineText(true) : this.geometry(() => { if (path) { commands.vector.replace(path, getCanvasVectorContours(path, true), true); selection.editingVector = true; } })),
			action('vectorConvert', localize('sessions.design.vectorConvert', 'Convert to path'), shape?.kind === 'rectangle' || shape?.kind === 'ellipse', () => { if (shape) { commands.vector.convert(shape); selection.editingVector = true; this.editor.renderShapes(); } }),
			action('vectorEdit', localize('sessions.design.vectorEdit', 'Edit vector'), !!path, () => { selection.editingVector = true; this.editor.renderShapes(); }),
			action('vectorNetwork', localize('sessions.design.vectorNetwork', 'Convert to vector network'), !!path && !path.network, () => { if (path) { selection.selectNode(0, 0); commands.vector.update(withCanvasVectorNetwork(path, toCanvasVectorNetwork(path))); } }),
			action('networkConnect', localize('sessions.design.networkConnect', 'Connect selected nodes'), !!path?.network && selection.nodeIndices.size === 2, () => this.geometry(() => {
				if (!path?.network) return;
				const [start, end] = selection.nodeIndices;
				const result = intersectCanvasPath(path, connectCanvasNetwork(path.network, start, end));
				commands.vector.update(withCanvasVectorNetwork(path, result.network));
				selection.selectNode(0, result.vertices.get(end) ?? 0);
			})),
			action('networkSplit', localize('sessions.design.networkSplit', 'Split segment'), !!path?.network, () => { if (path?.network) { selection.nodeIndex = path.network.vertices.length; commands.vector.insertNode(path, this.edgeIndex, 0); } }),
			action('networkDeleteEdge', localize('sessions.design.networkDeleteEdge', 'Delete segment'), !!path?.network && path.network.edges.length > 1, () => {
				if (path?.network) commands.vector.update(withCanvasVectorNetwork(path, removeCanvasNetworkEdge(path.network, this.edgeIndex)));
			}),
			action('vectorCorner', localize('sessions.design.vectorCorner', 'Make corner'), !!path, () => { if (path) { commands.vector.corner(path, selection.contourIndex, selection.nodeIndices); } }),
			action('vectorSmooth', localize('sessions.design.vectorSmooth', 'Make smooth'), !!path, () => { if (path) { commands.vector.setMirroring(path, selection.contourIndex, selection.nodeIndices, 'angle-length'); } }),
			action('vectorReverse', localize('sessions.design.vectorReverse', 'Reverse path'), !!path, () => { if (path) { commands.vector.reverse(path, selection.contourIndex); } }),
			action('vectorCut', localize('sessions.design.vectorCut', 'Cut at node'), !!path, () => { if (path) { commands.vector.cut(path, selection.contourIndex, selection.nodeIndex); } }),
			action('vectorJoin', localize('sessions.design.vectorJoinContours', 'Join contours'), !!path && !path.network && canvasPathContours(path).filter(contour => !contour.closed).length >= 2, () => { if (path) { const contours = canvasPathContours(path); const next = contours.findIndex((contour, index) => index !== selection.contourIndex && !contour.closed); commands.vector.join(path, selection.contourIndex, next); } }),
			...(contextMenu && path ? [
				action('addNode', localize('sessions.design.addNode', 'Add node'), true, () => this.addPathNode(path)),
				action('removeNode', localize('sessions.design.removeNode', 'Remove node'), selection.nodeIndices.size > 0, () => {
					commands.vector.removeNodes(path, selection.contourIndex, selection.nodeIndices);
				}),
			] : []),
		];
	}

	private addPathNode(path: CanvasPath): void {
		const { selection, commands } = this.editor;
		if (path.network) {
			const edge = canvasNetworkAdjacency(path.network)[selection.nodeIndex]?.[0];
			if (edge === undefined) return;
			selection.nodeIndex = path.network.vertices.length;
			commands.vector.insertNode(path, edge, 0);
		} else {
			const contour = canvasPathEditingContours(path)[selection.contourIndex];
			const index = Math.min(selection.nodeIndex, contour.nodes.length - (contour.closed ? 1 : 2));
			selection.nodeIndex = index + 1;
			commands.vector.insertNode(path, selection.contourIndex, index);
		}
	}

	private outlineText(splitGlyphs: boolean): Promise<void> {
		return this.runEdit(async () => {
			const converted: CanvasShape[] = [];
			for (const shape of this.selected) converted.push(shape.kind === 'text' ? await outlineCanvasText(shape, splitGlyphs) : shape);
			if (!splitGlyphs && converted.length > 1) await loadCanvasVectorGeometry();
			return converted;
		}, converted => {
			const { selection, commands } = this.editor;
			if (splitGlyphs || converted.length === 1) {
				commands.updateShapes(converted);
			} else {
				const id = commands.flatten(selection.ids, getCanvasVectorContours, new Map(converted.map(shape => [shape.id, shape])));
				if (id) selection.set([id]);
			}
			selection.editingVector = !splitGlyphs;
			this.message.textContent = localize('sessions.design.outlineComplete', 'Text converted to editable vector paths. Undo restores the text.');
		});
	}

	private geometry(edit: () => void): Promise<void> {
		return this.runEdit(loadCanvasVectorGeometry, edit);
	}

	private showError(error: unknown): void {
		this.message.textContent = localize('sessions.design.vectorFailed', 'Could not calculate the vector: {0}', String(error));
	}

	private async runEdit<T>(prepare: () => Promise<T>, edit: (result: T) => void): Promise<void> {
		if (!this.editable) return;
		const current = this.editor.captureSelection();
		this.running = true;
		this.update();
		try {
			const result = await prepare();
			if (this.isDisposed || !current()) return;
			edit(result);
			this.editor.renderShapes();
		} catch (error) {
			if (!this.isDisposed && current()) this.showError(error);
		} finally {
			this.running = false;
			if (!this.isDisposed) this.update();
		}
	}

	public update(): void {
		if (!this.canWidth) this.editor.selection.editingWidth = false;
		if (this.pending && !this.preview) this.cancel();
		const actions = this.getActions();
		this.domNode.hidden = !this.path && !actions.some(action => action.enabled) && !this.running;
		if (this.path) {
			const { selection } = this.editor;
			const contours = this.contours;
			selection.contourIndex = Math.min(selection.contourIndex, contours.length - 1);
			const count = contours[selection.contourIndex].nodes.length;
			if (selection.nodeIndex >= count) selection.nodeIndex = count - 1;
		}
		for (const action of actions) { const button = this.buttons.get(action.id); if (button) { button.enabled = action.enabled; button.element.hidden = !action.enabled && !this.running; if (action.id === 'sessions.design.variableWidth') { button.element.setAttribute('aria-pressed', String(this.editor.selection.editingWidth)); } } }
		this.fields.hidden = !this.path;
		for (const update of this.updates) { update(); }
	}
}
