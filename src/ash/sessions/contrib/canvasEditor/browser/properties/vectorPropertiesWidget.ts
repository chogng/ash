import type { ICanvasEditor } from '../canvasEditorBrowser.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { canvasPathEndpoints } from '../../common/model/canvasVectorStroke.js';
import { Color } from '../../../../../base/common/color.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { createCanvasColorPicker } from '../widget/canvasColorPicker.js';
import { VectorAppearanceWidget } from './vectorAppearanceWidget.js';
import { importCanvasOutlineFont, outlineCanvasText } from '../rendering/canvasTextOutlines.js';
import { clearCanvasTextMeasurements } from '../rendering/canvasTextRendering.js';
import { connectCanvasNetwork, canvasNetworkRegions, paintCanvasNetworkFromPath, toCanvasVectorNetwork, withCanvasVectorNetwork } from '../../common/model/canvasVectorNetwork.js';
import { intersectCanvasNetwork, simplifyCanvasNetwork } from '../../common/model/canvasVectorTopology.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { getCanvasNetworkIntersections, getCanvasVectorContours, loadCanvasVectorGeometry } from '../rendering/canvasVectorGeometry.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { canvasBooleanOperations, canvasVectorFlatten, canvasVectorOutline } from '../canvasEditorActions.js';
import { bindPropertyFields } from './canvasPropertyFields.js';
import { canvasPathContours, canvasPathEditingContours, canvasPathFillContours, isCanvasVector, type CanvasPath } from '../../common/model/canvasVector.js';

/** Accessible controls and context actions share availability and the same document commands. */
export class VectorPropertiesWidget extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly fields: HTMLElement;
	private readonly message: HTMLElement;
	private readonly buttons = new Map<string, Button>();
	private readonly updates: (() => void)[] = [];
	private readonly appearance: VectorAppearanceWidget;
	private running = false;
	private edgeIndex = 0;
	private regionIndex = 0;
	private simplification: { source: CanvasPath; network: ReturnType<typeof toCanvasVectorNetwork>; version: string; result: CanvasPath; amount: number; } | undefined;
	constructor(
		private readonly editor: ICanvasEditor,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const { ownerDocument: document, selection, commands } = editor;
		this.domNode = h(document, 'details', { className: 'ash-design-property-section ash-design-vector-properties', properties: { open: true } }, h(document, 'summary', { className: 'ash-design-property-disclosure' }, localize('sessions.design.vectorTools', 'Vector tools')));
		const content = h(document, 'div', { className: 'ash-design-property-fields' }); this.domNode.append(content);
		this.appearance = this._register(new VectorAppearanceWidget(editor));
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
			if (!this.simplification || !this.editable || !Number.isFinite(simplifyInput.valueAsNumber)) { return; }
			this.previewSimplification(Math.max(0, Math.min(100, simplifyInput.valueAsNumber))); editor.renderShapes();
		}));
		this._register(addDisposableListener(simplifyInput, 'keydown', event => { if (event.key === 'Escape') { this.cancel(); editor.renderShapes(); editor.focus(); event.preventDefault(); event.stopPropagation(); } else if (event.key === 'Enter') { this.applySimplification(); event.preventDefault(); } }));
		this.updates.push(() => {
			simplifyFields.hidden = !this.simplification;
			if (this.simplification) { simplifyInput.value = String(this.simplification.amount); simplifyInput.setAttribute('aria-valuetext', localize('sessions.design.vectorSimplificationValue', '{0} percent', this.simplification.amount)); simplifyCount.textContent = localize('sessions.design.vectorSimplificationCount', '{0} → {1} points', toCanvasVectorNetwork(this.simplification.source).vertices.length, toCanvasVectorNetwork(this.simplification.result).vertices.length); }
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
		const { select, action } = bindPropertyFields(this._store, this.fields, this.updates, () => this.editable, () => editor.renderShapes());
		select(localize('sessions.design.vectorContour', 'Contour'),
			() => (this.path ? canvasPathEditingContours(this.path) : []).map((_, i) => [String(i), String(i + 1)]),
			() => String(this.path?.network ? 0 : selection.contourIndex), value => {
				selection.contourIndex = Number(value);
				selection.nodeIndex = 0;
				selection.editingVector = true;
			});
		select(localize('sessions.design.vectorMirroring', 'Handle mirroring'), [['none', localize('sessions.design.vectorIndependent', 'None')], ['angle', localize('sessions.design.vectorAngle', 'Angle')], ['angle-length', localize('sessions.design.vectorAngleLength', 'Angle and length')]], () => this.path ? canvasPathEditingContours(this.path)[selection.contourIndex]?.nodes[selection.nodeIndex]?.mirroring ?? 'none' : 'none', value => { if (this.path) { commands.vector.setMirroring(this.path, selection.contourIndex, selection.nodeIndices, value as 'none' | 'angle' | 'angle-length'); } });
		select(localize('sessions.design.vectorFillRule', 'Fill rule'), [['nonzero', localize('sessions.design.vectorNonzero', 'Nonzero')], ['evenodd', localize('sessions.design.vectorEvenOdd', 'Even odd')]], () => this.path?.fillRule ?? 'nonzero', value => { if (this.path) { commands.updateShape({ ...this.path, fillRule: value as 'nonzero' | 'evenodd' }); } });
		select(localize('sessions.design.vectorCap', 'Stroke cap'), [['butt', localize('sessions.design.vectorButt', 'Butt')], ['round', localize('sessions.design.vectorRound', 'Round')], ['square', localize('sessions.design.vectorSquare', 'Square')]], () => this.path?.strokeCap ?? 'butt', value => { if (this.path) { commands.vector.setEndpoints({ ...this.path, strokeCap: value as 'butt' | 'round' | 'square' }, canvasPathEndpoints(this.path), undefined); } });
		select(localize('sessions.design.vectorJoin', 'Stroke join'), [['miter', localize('sessions.design.vectorMiter', 'Miter')], ['round', localize('sessions.design.vectorRound', 'Round')], ['bevel', localize('sessions.design.vectorBevel', 'Bevel')]], () => this.path?.strokeJoin ?? 'miter', value => { if (this.path) { commands.updateShape({ ...this.path, strokeJoin: value as 'miter' | 'round' | 'bevel' }); } });
		const stroke = this._register(createCanvasColorPicker(instantiation, document, { color: localize('sessions.design.vectorStroke', 'Stroke color'), value: localize('sessions.design.vectorStroke', 'Stroke color'), opacity: localize('sessions.design.strokeOpacity', 'Stroke opacity (%)') }));
		stroke.domNode.classList.add('ash-design-property-wide'); this.fields.append(stroke.domNode);
		this._register(stroke.onDidCommitColor(color => { if (this.path && this.editable) { commands.updateShape({ ...this.path, stroke: Color.Format.CSS.formatHexA(color, true) }); } }));
		action(localize('sessions.design.strokeReset', 'Use fill color for stroke'), () => {
			if (this.path) commands.updateShape({ ...this.path, stroke: undefined });
		}, () => this.path?.stroke !== undefined);
		this.updates.push(() => {
			stroke.enabled = this.editable;
			stroke.setColor(Color.Format.CSS.parseHex(this.path?.stroke ?? this.path?.fill ?? '#000000')!, this.path?.id);
		});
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
				const edges = network.edges.map((edge, i) => i === this.edgeIndex
					? { ...edge, [point]: { ...edge[point], [axis]: value / size(path) } } : edge);
				commands.vector.update(withCanvasVectorNetwork(path, { ...network, edges }));
			});
		}
		const regions = () => this.path?.network ? canvasNetworkRegions(this.path.network) : [];
		const region = () => regions()[this.regionIndex];
		const hasRegion = () => !!region();
		fields.select(localize('sessions.design.networkRegion', 'Fill region'),
			() => regions().map((_, i) => [String(i), String(i + 1)]),
			() => String(this.regionIndex), value => { this.regionIndex = Number(value); }, undefined, hasRegion);
		fields.checkbox(localize('sessions.design.networkRegionFilled', 'Region filled'), () => region()?.filled ?? false, filled => {
			const path = this.path, network = path?.network;
			if (!path || !network) return;
			const keys = new Set(network.unfilledRegions);
			if (filled) keys.delete(region().key);
			else keys.add(region().key);
			commands.vector.update(withCanvasVectorNetwork(path, { ...network, unfilledRegions: [...keys] }));
		}, undefined, hasRegion);
		fields.checkbox(localize('sessions.design.networkPaint', 'Paint regions'), () => selection.paintingVector, paint => {
			selection.paintingVector = paint;
			selection.editingVector = true;
			editor.focus();
		});
		const regionColor = this._register(createCanvasColorPicker(instantiation, document, { color: localize('sessions.design.networkRegionColor', 'Region color'), value: localize('sessions.design.networkRegionColor', 'Region color'), opacity: localize('sessions.design.regionOpacity', 'Region opacity (%)') }));
		regionColor.domNode.classList.add('ash-design-property-wide'); networkFields.append(regionColor.domNode);
		this._register(regionColor.onDidCommitColor(color => {
			const path = this.path, network = path?.network;
			if (!path || !network || !this.editable || !hasRegion()) return;
			const regionFills = { ...network.regionFills, [region().key]: Color.Format.CSS.formatHexA(color, true) };
			commands.vector.update(withCanvasVectorNetwork(path, { ...network, regionFills }));
		}));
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
			const key = region()?.key;
			regionColor.enabled = this.editable && hasRegion();
			regionColor.setColor(Color.Format.CSS.parseHex(network?.regionFills?.[key] ?? this.path?.fill ?? '#000000')!, `${this.path?.id}:${key}`);
		});
		content.append(this.appearance.domNode);
		this.message = h(document, 'div', { className: 'ash-design-property-wide', attributes: { role: 'status', 'aria-live': 'polite' } }); content.append(this.message);
	}
	private get selected(): readonly CanvasShape[] { return this.editor.selection.shapes; }
	private get shape(): CanvasShape | undefined { return this.editor.selection.singleShape; }
	private get path(): CanvasPath | undefined { const shape = this.shape; return shape?.kind === 'path' ? shape : undefined; }
	private get editable(): boolean { return !this.running && !this.appearance.preview && !this.editor.workingCopy.isBusy && this.selected.every(shape => !this.editor.commands.components.isInstanceChild(shape.id)); }
	public get preview(): CanvasPath | undefined { if (this.appearance.preview) { return this.appearance.preview; } return this.simplification && this.simplification.version === this.editor.workingCopy.model.version && this.path?.id === this.simplification.source.id ? this.simplification.result : undefined; }
	public cancel(): void { this.simplification = undefined; this.appearance.cancel(); }
	private previewSimplification(amount: number): void {
		const source = this.simplification?.source ?? this.path; if (!source) { return; }
		let network = this.simplification?.network;
		if (!network) { const original = toCanvasVectorNetwork(source); network = intersectCanvasNetwork(original, getCanvasNetworkIntersections(original, source.width, source.height)).network; if (!source.network) { network = paintCanvasNetworkFromPath(source, network); } }
		const result = simplifyCanvasNetwork(network, source.width, source.height, amount / 20);
		this.simplification = { source, network, version: this.editor.workingCopy.model.version, amount, result: result.network === network ? source : withCanvasVectorNetwork(source, result.network) };
	}
	private applySimplification(): void {
		const preview = this.preview; if (!preview || !this.editable) { return; }
		const source = this.simplification!.source; this.cancel();
		if (preview !== source) { this.editor.commands.vector.update(preview); this.editor.selection.selectNode(0, 0); }
		this.editor.renderShapes(); this.editor.focus();
	}
	public getActions(): readonly IAction[] {
		const shape = this.shape, path = this.path, editable = this.editable;
		const hasText = this.selected.some(shape => shape.kind === 'text');
		const canFlattenText = hasText && this.selected.every(shape => shape.kind === 'text' || isCanvasVector(shape)) && (this.selected.length === 1 || this.editor.commands.canGroup(this.editor.selection.ids));
		const action = (id: string, label: string, enabled: boolean, run: () => unknown): IAction => ({ id: `sessions.design.${id}`, label, tooltip: label, enabled: editable && enabled, run: () => { try { const result = run(); this.editor.focus(); return result; } catch (error) { this.message.textContent = localize('sessions.design.vectorFailed', 'Could not calculate the vector: {0}', String(error)); } } });
		return [
			...this.appearance.getActions().map(action => ({ ...action, enabled: action.enabled && !this.simplification && !this.running })),
			action('networkIntersections', localize('sessions.design.networkIntersections', 'Add intersection nodes'), !!path && !this.simplification, () => this.geometry(() => {
				if (!path) { return; } const network = toCanvasVectorNetwork(path), hits = getCanvasNetworkIntersections(network, path.width, path.height);
				if (hits.length) { const result = intersectCanvasNetwork(network, hits); this.editor.commands.vector.update(withCanvasVectorNetwork(path, path.network ? result.network : paintCanvasNetworkFromPath(path, result.network))); this.editor.selection.selectNode(0, result.vertices.get(this.editor.selection.nodeIndex) ?? 0); }
				this.message.textContent = hits.length ? localize('sessions.design.networkIntersectionsComplete', 'Crossings now share editable nodes.') : localize('sessions.design.networkNoIntersections', 'No unconnected intersections found.');
			})),
			action('networkMerge', localize('sessions.design.networkMerge', 'Merge selected nodes'), !!path && this.editor.selection.editingVector && this.editor.selection.nodeIndices.size > 1 && !this.simplification, () => { if (path) { const index = this.editor.commands.vector.mergeNodes(path, this.editor.selection.contourIndex, this.editor.selection.nodeIndices); this.editor.selection.selectNode(0, index); this.editor.renderShapes(); } }),
			action('vectorHeal', localize('sessions.design.vectorHeal', 'Delete and heal'), !!path && this.editor.selection.editingVector && this.editor.selection.nodeIndices.size > 0 && !this.simplification, () => { if (path) { this.editor.commands.vector.healNodes(path, this.editor.selection.contourIndex, this.editor.selection.nodeIndices); this.editor.selection.selectNode(0, 0); this.editor.renderShapes(); } }),
			action('vectorSimplify', localize('sessions.design.vectorSimplify', 'Simplify vector'), !!path && !this.simplification, () => this.geometry(() => this.previewSimplification(20))),
			action('vectorSimplifyApply', localize('sessions.design.vectorSimplifyApply', 'Apply simplification'), !!this.simplification, () => this.applySimplification()),
			action('vectorSimplifyCancel', localize('sessions.design.vectorSimplifyCancel', 'Cancel simplification'), !!this.simplification, () => { this.cancel(); this.editor.renderShapes(); }),
			...canvasBooleanOperations.map(([operation, label]) => action(`vector${operation}`, label(), this.editor.commands.canCombine(this.editor.selection.ids) || (shape?.kind === 'group' && !!shape.booleanOperation), () => this.geometry(() => {
				if (shape?.kind === 'group' && shape.booleanOperation) { this.editor.commands.updateShape({ ...shape, booleanOperation: operation }); }
				else { const id = this.editor.commands.group(this.editor.selection.ids, operation); if (id) { this.editor.selection.set([id]); } }
			}))),
			action('vectorFlatten', canvasVectorFlatten(), canFlattenText || (!!shape && isCanvasVector(shape)) || this.editor.commands.canCombine(this.editor.selection.ids), () => canFlattenText ? this.outlineText(false) : this.geometry(() => { if (!shape) { const id = this.editor.commands.flatten(this.editor.selection.ids, getCanvasVectorContours); if (id) { this.editor.selection.set([id]); this.editor.selection.editingVector = true; } } else if (shape) { const contours = shape.kind === 'path' && !shape.strokeWidth ? canvasPathFillContours(shape) : getCanvasVectorContours(shape); if (contours.length) { this.editor.commands.vector.replace(shape, contours); this.editor.selection.editingVector = true; } else { this.message.textContent = localize('sessions.design.vectorEmpty', 'The result is empty. Move the original layers to change the overlap.'); } } })),
			action('vectorOutline', canvasVectorOutline(), (hasText && this.selected.every(shape => shape.kind === 'text')) || !!path?.strokeWidth, () => hasText ? this.outlineText(true) : this.geometry(() => { if (path) { this.editor.commands.vector.replace(path, getCanvasVectorContours(path, true), true); this.editor.selection.editingVector = true; } })),
			action('vectorConvert', localize('sessions.design.vectorConvert', 'Convert to path'), shape?.kind === 'rectangle' || shape?.kind === 'ellipse', () => { if (shape) { this.editor.commands.vector.convert(shape); this.editor.selection.editingVector = true; this.editor.renderShapes(); } }),
			action('vectorEdit', localize('sessions.design.vectorEdit', 'Edit vector'), !!path, () => { this.editor.selection.editingVector = true; this.editor.renderShapes(); }),
			action('vectorNetwork', localize('sessions.design.vectorNetwork', 'Convert to vector network'), !!path && !path.network, () => { if (path) { this.editor.selection.selectNode(0, 0); this.editor.commands.vector.update(withCanvasVectorNetwork(path, toCanvasVectorNetwork(path))); } }),
			action('networkConnect', localize('sessions.design.networkConnect', 'Connect selected nodes'), !!path?.network && this.editor.selection.nodeIndices.size === 2, () => { const indices = [...this.editor.selection.nodeIndices]; return this.geometry(() => { if (path?.network) { const [start, end] = indices, network = connectCanvasNetwork(path.network, start, end); const result = intersectCanvasNetwork(network, getCanvasNetworkIntersections(network, path.width, path.height), path.network); this.editor.commands.vector.update(withCanvasVectorNetwork(path, result.network)); this.editor.selection.selectNode(0, result.vertices.get(end) ?? 0); } }); }),
			action('networkSplit', localize('sessions.design.networkSplit', 'Split segment'), !!path?.network, () => { if (path?.network) { this.editor.selection.nodeIndex = path.network.vertices.length; this.editor.commands.vector.insertNode(path, this.edgeIndex, 0); } }),
			action('networkDeleteEdge', localize('sessions.design.networkDeleteEdge', 'Delete segment'), !!path?.network && path.network.edges.length > 1, () => { if (path?.network) { const removed = path.network.edges[this.edgeIndex].id; this.editor.commands.vector.update(withCanvasVectorNetwork(path, { ...path.network, edges: path.network.edges.filter((_, i) => i !== this.edgeIndex), unfilledRegions: path.network.unfilledRegions?.filter(key => !key.split(',').includes(removed)), regionFills: path.network.regionFills ? Object.fromEntries(Object.entries(path.network.regionFills).filter(([key]) => !key.split(',').includes(removed))) : undefined })); } }),
			action('vectorCorner', localize('sessions.design.vectorCorner', 'Make corner'), !!path, () => { if (path) { this.editor.commands.vector.corner(path, this.editor.selection.contourIndex, this.editor.selection.nodeIndices); } }),
			action('vectorSmooth', localize('sessions.design.vectorSmooth', 'Make smooth'), !!path, () => { if (path) { this.editor.commands.vector.setMirroring(path, this.editor.selection.contourIndex, this.editor.selection.nodeIndices, 'angle-length'); } }),
			action('vectorReverse', localize('sessions.design.vectorReverse', 'Reverse path'), !!path, () => { if (path) { this.editor.commands.vector.reverse(path, this.editor.selection.contourIndex); } }),
			action('vectorCut', localize('sessions.design.vectorCut', 'Cut at node'), !!path, () => { if (path) { this.editor.commands.vector.cut(path, this.editor.selection.contourIndex, this.editor.selection.nodeIndex); } }),
			action('vectorJoin', localize('sessions.design.vectorJoinContours', 'Join contours'), !!path && !path.network && canvasPathContours(path).filter(contour => !contour.closed).length >= 2, () => { if (path) { const contours = canvasPathContours(path); const next = contours.findIndex((contour, index) => index !== this.editor.selection.contourIndex && !contour.closed); this.editor.commands.vector.join(path, this.editor.selection.contourIndex, next); } }),
		];
	}
	private async outlineText(splitGlyphs: boolean): Promise<void> {
		if (!this.editable) { return; }
		const selected = this.selected, version = this.editor.workingCopy.model.version, ids = [...this.editor.selection.ids].join(',');
		this.running = true; this.update();
		try {
			const converted: CanvasShape[] = [];
			for (const shape of selected) { converted.push(shape.kind === 'text' ? await outlineCanvasText(shape, splitGlyphs) : shape); }
			if (!splitGlyphs && converted.length > 1) { await loadCanvasVectorGeometry(); }
			if (this.isDisposed || version !== this.editor.workingCopy.model.version || ids !== [...this.editor.selection.ids].join(',')) { return; }
			if (splitGlyphs || converted.length === 1) { this.editor.commands.updateShapes(converted); }
			else { const id = this.editor.commands.flatten(this.editor.selection.ids, getCanvasVectorContours, new Map(converted.map(shape => [shape.id, shape]))); if (id) { this.editor.selection.set([id]); } }
			this.editor.selection.editingVector = !splitGlyphs; this.message.textContent = localize('sessions.design.outlineComplete', 'Text converted to editable vector paths. Undo restores the text.'); this.editor.renderShapes();
		} catch (error) { if (!this.isDisposed) { this.message.textContent = localize('sessions.design.vectorFailed', 'Could not calculate the vector: {0}', String(error)); } }
		finally { this.running = false; if (!this.isDisposed) { this.update(); } }
	}
	private async geometry(edit: () => void): Promise<void> {
		if (!this.editable) { return; }
		const version = this.editor.workingCopy.model.version, ids = [...this.editor.selection.ids].join(',');
		this.running = true; this.update();
		try { await loadCanvasVectorGeometry(); if (!this.isDisposed && version === this.editor.workingCopy.model.version && ids === [...this.editor.selection.ids].join(',')) { edit(); this.editor.renderShapes(); } }
		catch (error) { if (!this.isDisposed) { this.message.textContent = localize('sessions.design.vectorFailed', 'Could not calculate the vector: {0}', String(error)); } }
		finally { this.running = false; if (!this.isDisposed) { this.update(); } }
	}
	public update(): void {
		this.appearance.update();
		if (this.simplification && !this.preview) { this.cancel(); }
		const actions = this.getActions();
		this.domNode.hidden = !this.path && !actions.some(action => action.enabled) && !this.running;
		if (this.path) { this.editor.selection.contourIndex = Math.min(this.editor.selection.contourIndex, canvasPathEditingContours(this.path).length - 1); }
		for (const action of actions) { const button = this.buttons.get(action.id); if (button) { button.enabled = action.enabled; button.element.hidden = !action.enabled && !this.running; if (action.id === 'sessions.design.variableWidth') { button.element.setAttribute('aria-pressed', String(this.editor.selection.editingWidth)); } } }
		this.fields.hidden = !this.path;
		for (const update of this.updates) { update(); }
	}
}
