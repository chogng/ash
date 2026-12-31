import { NativeBoard } from '../common/model/canvasNativeBoard.js';
import { CanvasTool } from '../common/canvasKinds.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { shapeCommentThread, type CanvasCommentPin } from '../common/model/canvasDocument.js';
import { h } from '../../../../base/browser/dom.js';
import type { IRectangle } from '../../../../base/common/layout.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { ArtifactCommentPin } from '../../artifact/browser/artifactCommentPin.js';
import { ArtifactComments } from '../../artifact/browser/artifactComments.js';
import type { CommentTarget } from '../../../../workbench/contrib/comments/common/resourceComments.js';
import { canvasBounds, type CanvasPoint } from '../common/canvasGeometry.js';
import { type ShapeEntry, canvasShapeLabel, describeCanvasShape } from '../common/model/canvasShapes.js';
import type { CanvasFrameNavigator } from './canvasFrameNavigator.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';

export class CanvasComments extends Disposable {
	private readonly layer: HTMLElement;
	private readonly pageOutline: HTMLElement;
	private readonly markers = this._register(new DisposableMap<string, ArtifactCommentPin>());
	readonly view: ArtifactComments;
	private pending?: Pick<CanvasCommentPin, 'id' | 'point'>;

	constructor(private readonly editor: CanvasEditorWidget,
		private readonly pages: () => CanvasFrameNavigator | undefined, services: IInstantiationService) {
		super();
		this.pageOutline = h(editor.ownerDocument, 'div', { className: 'ash-canvas-review-page' });
		editor.canvasDomNode.append(this.pageOutline);
		this._register(toDisposable(() => this.pageOutline.remove()));
		this.layer = h(editor.ownerDocument, 'div', { className: 'ash-artifact-comment-pins' });
		editor.addOverlay(this.layer);
		this._register(toDisposable(() => this.layer.remove()));
		const { workingCopy, commands } = editor;
		this.view = this._register(new ArtifactComments(editor.domNode, {
			title: () => workingCopy.name,
			list: () => [
				...(NativeBoard.get(workingCopy.model.value.shapes) ? [] : workingCopy.model.shapeEntries.flatMap((entry, index) => entry.shape.comments?.length ? [this.target(entry, index)] : [])),
				...(workingCopy.model.value.commentPins ?? []).map(pin => this.pointTarget(pin)),
			],
			reveal: target => this.reveal(target.id),
			surface: () => editor.presentedFrame?.surface ?? editor.canvasDomNode,
			reviewArea: () => editor.presentedFrame?.reviewArea ?? (this.pages()?.selectedFrame ? this.pageOutline : undefined),
			onReviewChange: active => {
				if (active) {
					editor.finishEditing();
					editor.presentedFrame?.pause();
				}
				if (this.pages() || editor.currentTool !== CanvasTool.Select) editor.renderShapes();
			},
			commentAt: event => this.commentAt(event),
			write: (target, thread) => {
				if (target.id.startsWith('point:')) {
					const pins = workingCopy.model.value.commentPins ?? [];
					const id = target.id.slice(6);
					const pin = pins.find(item => item.id === id) ?? this.pending;
					if (!pin || pin.id !== id || workingCopy.isBusy) throw new Error(localize('comments.unavailable', 'The comment target is no longer available.'));
					const next = pins.filter(item => item.id !== id);
					if (thread) next.push({ ...pin, thread });
					workingCopy.model.setCommentPins(next);
					this.pending = undefined;
					return;
				}
				const shape = workingCopy.model.getShapeEntry(target.id)?.shape;
				if (!shape || workingCopy.isBusy || commands.components.isInstanceChild(shape.id)) throw new Error(localize('comments.unavailable', 'The comment target is no longer available.'));
				const { comments: _old, commentsResolved: _resolved, commentsStartedBy: _original, ...rest } = shape;
				commands.updateShape({
					...rest, ...(thread && { comments: thread.messages }),
					...(thread?.resolved && { commentsResolved: true }),
					...(thread?.startedBy !== undefined && { commentsStartedBy: thread.startedBy }),
				});
			},
			togglePins: visible => {
				this.layer.hidden = !visible;
				editor.domNode.classList.toggle('hide-comment-pins', !visible);
				if (visible) editor.renderShapes();
			},
			focus: () => editor.focus(),
		}, services));
		this._register(workingCopy.model.onDidChange(kind => {
			if (kind === 'replace') this.view.reset();
			else this.view.hide();
		}));
	}

	private pointTarget(pin: Pick<CanvasCommentPin, 'id' | 'point'> & Partial<Pick<CanvasCommentPin, 'thread'>>): CommentTarget {
		return { id: 'point:' + pin.id, label: 'X ' + Math.round(pin.point.x) + ', Y ' + Math.round(pin.point.y), thread: pin.thread, resume: pin.thread ? undefined : () => { this.pending = pin; } };
	}

	/** Selection commands keep the menu's original target even when the pointer was on a resize handle. */
	openSelection(point?: CanvasPoint, textAnchor?: HTMLElement): void {
		const { selection, workingCopy } = this.editor;
		if (selection.ids.size > 1 || workingCopy.isBusy) return;
		const id = selection.ids.size ? this.editor.objectContext.current?.[0]?.id : this.pages()?.selectedId;
		if (!id && (selection.ids.size || this.pages())) return;
		if (id && !point) {
			const anchors = this.editor.objectContext.selectionAnchor;
			this.open(id, textAnchor ?? anchors?.anchor ?? this.markers.get(id)?.element, anchors?.horizontalAnchor);
			return;
		}
		this.openAt(id, point ?? this.editor.viewportCenter());
	}

	private commentAt(event?: MouseEvent): void {
		const { selection, workingCopy } = this.editor;
		const presentation = this.editor.presentedFrame;
		presentation?.pause();
		if (workingCopy.isBusy) return;
		const point = event ? this.editor.toDesignPoint(event) : this.editor.viewportCenter();
		const selected = selection.ids.size === 1 ? [...selection.ids][0] : this.pages()?.selectedId;
		const id = presentation ? presentation.id : event ? this.editor.hitTest(point)?.id : selected;
		if (!id && (presentation || this.pages())) return;
		if (id && !event && !presentation) {
			this.open(id, this.markers.get(id)?.element);
			return;
		}
		this.openAt(id, point, event);
	}

	private openAt(id: string | undefined, point: CanvasPoint, event?: MouseEvent): void {
		const { canvasDomNode } = this.editor;
		const presentation = this.editor.presentedFrame;
		const surface = presentation?.surface ?? canvasDomNode;
		const anchor = () => {
			const box = surface.getBoundingClientRect();
			const { panX, panY, scale } = this.editor.viewport;
			if (presentation) return { left: event?.clientX ?? box.left + box.width / 2, top: event?.clientY ?? box.top + box.height / 2, width: 1, height: 1 };
			return { left: box.left + panX + point.x * scale, top: box.top + panY + point.y * scale, width: 1, height: 1 };
		};
		if (id) {
			this.open(id, surface, undefined, anchor);
		} else {
			this.pending = { id: generateUuid(), point };
			this.view.open(this.pointTarget(this.pending), surface, undefined, anchor);
		}
	}

	private target({ shape, ancestors }: ShapeEntry, position: number): CommentTarget {
		const index = this.pages()?.frames.findIndex(frame => frame.id === shape.id || ancestors.includes(frame.id)) ?? -1;
		const page = index >= 0 ? localize('sessions.artifacts.pageNumber', 'Page {0}', index + 1) : undefined;
		return {
			id: shape.id, label: [page, canvasShapeLabel(shape)].filter(Boolean).join(' · '),
			detail: [describeCanvasShape(shape, position), shape.kind === 'text' ? shape.text : undefined, shape.id].filter(Boolean).join(' · '),
			thread: shapeCommentThread(shape),
			readOnly: this.editor.commands.components.isInstanceChild(shape.id),
		};
	}

	private reveal(id: string): HTMLElement | undefined {
		if (this.editor.presentedFrame) return this.editor.presentedFrame.reveal(id);
		const pin = this.editor.workingCopy.model.value.commentPins?.find(item => 'point:' + item.id === id);
		if (pin) {
			this.editor.ensureVisible({ ...pin.point, width: 1, height: 1 });
			return this.layer.hidden ? undefined : this.markers.get(id)?.element;
		}
		const entry = this.editor.workingCopy.model.getShapeEntry(id);
		if (!entry) return;
		const pages = this.pages();
		const frame = pages?.frames.find(item => item.id === id || entry.ancestors.includes(item.id));
		if (frame && frame.id !== pages?.selectedId) pages?.select(frame.id);
		if (id !== frame?.id) this.editor.selectShape(id);
		this.editor.ensureVisible(canvasBounds([entry.world]));
		const marker = this.markers.get(id)?.element;
		return !this.layer.hidden && !marker?.hidden ? marker : undefined;
	}

	open(id: string, anchor?: HTMLElement, horizontalAnchor?: HTMLElement, getAnchor?: () => IRectangle): void {
		const { model } = this.editor.workingCopy;
		const entries = model.shapeEntries;
		const board = NativeBoard.get(model.value.shapes);
		const index = board ? board.byId.get(id) ?? -1 : entries.findIndex(item => item.shape.id === id);
		if (index < 0 || this.editor.workingCopy.isBusy || this.editor.commands.components.isInstanceChild(id) && !entries[index].shape.comments?.length) return;
		this.view.open(this.target(entries[index], index), anchor, horizontalAnchor, getAnchor);
	}

	update(entries: readonly ShapeEntry[], enabled: boolean): void {
		this.view.setVisible(enabled);
		if (!enabled || !this.editor.presentedFrame && this.view.activeId && !this.view.activeId.startsWith('point:') && !entries.some(entry => entry.shape.id === this.view.activeId)) this.view.hide();
		this.view.layout();
		const { panX, panY, scale } = this.editor.viewport;
		const frame = this.view.isReviewing && this.pages()?.selectedFrame;
		if (frame) {
			const style = this.pageOutline.style;
			style.left = panX + frame.x * scale + 'px';
			style.top = panY + frame.y * scale + 'px';
			style.width = frame.width * scale + 'px';
			style.height = frame.height * scale + 'px';
		}
		const remaining = new Set(this.markers.keys());
		const hidden = new Set<string>();
		let width: number | undefined;
		let height: number | undefined;
		const position = (marker: ArtifactCommentPin, x: number, y: number, w = 0, h = 0) => {
			width ??= this.layer.clientWidth;
			height ??= this.layer.clientHeight;
			marker.hidden = x < 0 || y + h < 0 || x - w > width || y > height;
			if (marker.hidden) return;
			// Align the bubble tip with the anchor while keeping the whole button clickable at the edges.
			marker.element.style.left = Math.max(0, Math.min(x - 5, width - 36)) + 'px';
			marker.element.style.top = Math.max(0, Math.min(y - 30, height - 36)) + 'px';
		};
		for (const { shape, world, ancestors } of entries) {
			if (shape.visible === false) hidden.add(shape.id);
			if (shape.commentsResolved || !shape.comments?.length || hidden.has(shape.id) || ancestors.some(id => hidden.has(id))) continue;
			const id = shape.id;
			remaining.delete(id);
			const label = localize('sessions.artifacts.slides.shapeComments', 'Shape comments ({0})', shape.comments.length);
			let marker = this.markers.get(id);
			if (!marker) {
				marker = this.markers.set(id, this.view.createPin(this.layer, () => {
					this.editor.finishEditing();
					this.open(id, this.reveal(id));
				}));
			}
			marker.update(id, label, shapeCommentThread(shape)!);
			const bounds = canvasBounds([world]);
			position(marker, panX + (bounds.x + bounds.width) * scale, panY + bounds.y * scale, bounds.width * scale, bounds.height * scale);
		}
		if (enabled && !this.pages()) for (const pin of this.editor.workingCopy.model.value.commentPins ?? []) {
			if (pin.thread.resolved) continue;
			const target = this.pointTarget(pin);
			const { id } = target;
			remaining.delete(id);
			let marker = this.markers.get(id);
			if (!marker) {
				marker = this.markers.set(id, this.view.createPin(this.layer, anchor => {
					const current = this.editor.workingCopy.model.value.commentPins?.find(item => item.id === pin.id);
					if (current) this.view.open(this.pointTarget(current), anchor);
				}));
			}
			marker.update(id, localize('comments.at', 'Comments at {0}', target.label), pin.thread);
			position(marker, panX + pin.point.x * scale, panY + pin.point.y * scale);
		}
		for (const id of remaining) this.markers.deleteAndDispose(id);
	}
}
