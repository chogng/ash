import { generateUuid } from '../../../../base/common/uuid.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import type { CanvasCommentPin } from '../common/model/canvasDocument.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ArtifactComments } from '../../artifact/browser/artifactComments.js';
import type { CommentTarget } from '../../../../workbench/contrib/comments/common/resourceComments.js';
import { canvasBounds } from '../../canvas/common/canvasGeometry.js';
import { getCanvasShapeEntries, type ShapeEntry } from '../common/model/hitTest.js';
import type { CanvasEditorContributionContext } from './canvasEditorBrowser.js';
import { canvasShapeLabel, describeCanvasShape } from './canvasShapeDescription.js';
import type { CanvasFrameNavigator } from './canvasFrameNavigator.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';

export class CanvasComments extends Disposable {
	private readonly layer: HTMLElement;
	private readonly markers = this._register(new DisposableMap<string, Button>());
	readonly view: ArtifactComments;
	private readonly placement = this._register(new DisposableStore());
	private pending?: Pick<CanvasCommentPin, 'id' | 'point'>;

	constructor(private readonly context: CanvasEditorContributionContext, private readonly editor: CanvasEditorWidget,
		private readonly pages: () => CanvasFrameNavigator | undefined, services: IInstantiationService) {
		super();
		this.layer = h(context.ownerDocument, 'div', { className: 'ash-comment-pins' });
		editor.addOverlay(this.layer);
		this._register(toDisposable(() => this.layer.remove()));
		const { workingCopy, commands, selection } = context;
		this.view = this._register(new ArtifactComments(context.editorDomNode, {
			title: () => workingCopy.name,
			list: () => [
				...this.entries().flatMap((entry, index) => entry.shape.comments?.length ? [this.target(entry, index)] : []),
				...(workingCopy.model.value.commentPins ?? []).map(pin => this.pointTarget(pin)),
			],
			reveal: target => this.reveal(target.id),
			canAdd: () => editor.presentedFrame ? !!editor.presentedFrame.id : selection.ids.size === 1 ? !commands.components.isInstanceChild([...selection.ids][0]) : !this.pages() || !!this.pages()?.selectedId,
			add: () => {
				const id = editor.presentedFrame?.id ?? (selection.ids.size === 1 ? [...selection.ids][0] : this.pages()?.selectedId);
				if (id) this.open(id);
				else this.place();
			},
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
				const shape = this.entries().find(entry => entry.shape.id === target.id)?.shape;
				if (!shape || workingCopy.isBusy || commands.components.isInstanceChild(shape.id)) throw new Error(localize('comments.unavailable', 'The comment target is no longer available.'));
				const { comments: _old, commentsResolved: _resolved, ...rest } = shape;
				commands.updateShape({ ...rest, ...(thread ? { comments: thread.messages } : {}), ...(thread?.resolved ? { commentsResolved: true } : {}) });
			},
			togglePins: visible => this.layer.hidden = !visible,
			focus: () => context.focusCanvas(),
		}, services));
		this._register(workingCopy.model.onDidChange(kind => {
			if (kind === 'replace') this.view.reset();
			else this.view.hide();
		}));
	}

	private pointTarget(pin: Pick<CanvasCommentPin, 'id' | 'point'> & Partial<Pick<CanvasCommentPin, 'thread'>>): CommentTarget {
		return { id: 'point:' + pin.id, label: 'X ' + Math.round(pin.point.x) + ', Y ' + Math.round(pin.point.y), thread: pin.thread, resume: pin.thread ? undefined : () => { this.pending = pin; } };
	}

	private place(): void {
		this.placement.clear();
		const { canvasDomNode, ownerDocument } = this.context;
		const hint = localize('comments.placeCanvas', 'Click to comment. Enter selects the center. Escape cancels.');
		const surface = h(ownerDocument, 'div', { className: 'ash-canvas-place-comment', attributes: { tabindex: '0', 'aria-label': hint } },
			h(ownerDocument, 'span', {}, hint));
		canvasDomNode.after(surface);
		this.placement.add(toDisposable(() => surface.remove()));
		const select = (clientX: number, clientY: number) => {
			this.placement.clear();
			this.pending = { id: generateUuid(), point: this.context.toDesignPoint({ clientX, clientY }) };
			this.view.open(this.pointTarget(this.pending));
		};
		this.placement.add(addDisposableListener(surface, 'click', event => select(event.clientX, event.clientY)));
		this.placement.add(addDisposableListener(surface, 'blur', () => this.placement.clear()));
		this.placement.add(addDisposableListener(surface, 'keydown', event => {
			if (event.key === 'Escape') { this.placement.clear(); this.context.focusCanvas(); }
			else if (event.key === 'Enter') {
				const box = surface.getBoundingClientRect();
				select(box.left + box.width / 2, box.top + box.height / 2);
			} else return;
			event.preventDefault();
			event.stopPropagation();
		}));
		surface.focus({ preventScroll: true });
		status(hint);
	}

	private entries(): readonly ShapeEntry[] {
		return getCanvasShapeEntries(this.context.workingCopy.model.value.shapes);
	}

	private target({ shape, ancestors }: ShapeEntry, position: number): CommentTarget {
		const index = this.pages()?.frames.findIndex(frame => frame.id === shape.id || ancestors.includes(frame.id)) ?? -1;
		const page = index >= 0 ? localize('sessions.artifacts.pageNumber', 'Page {0}', index + 1) : undefined;
		return {
			id: shape.id, label: [page, canvasShapeLabel(shape)].filter(Boolean).join(' · '),
			detail: [describeCanvasShape(shape, position), shape.kind === 'text' ? shape.text : undefined, shape.id].filter(Boolean).join(' · '),
			thread: shape.comments?.length ? { messages: shape.comments, resolved: shape.commentsResolved } : undefined,
			readOnly: this.context.commands.components.isInstanceChild(shape.id),
		};
	}

	private reveal(id: string): HTMLElement | undefined {
		if (this.editor.presentedFrame) return this.editor.presentedFrame.reveal(id);
		const pin = this.context.workingCopy.model.value.commentPins?.find(item => 'point:' + item.id === id);
		if (pin) {
			this.context.ensureVisible({ ...pin.point, width: 1, height: 1 });
			return this.layer.hidden ? undefined : this.markers.get(id)?.element;
		}
		const entry = this.entries().find(item => item.shape.id === id);
		if (!entry) return;
		const pages = this.pages();
		const frame = pages?.frames.find(item => item.id === id || entry.ancestors.includes(item.id));
		if (frame && frame.id !== pages?.selectedId) pages?.select(frame.id);
		if (id !== frame?.id) this.context.selectShape(id);
		this.context.ensureVisible(canvasBounds([entry.world]));
		const marker = this.markers.get(id)?.element;
		return !this.layer.hidden && !marker?.hidden ? marker : undefined;
	}

	open(id: string, anchor?: HTMLElement, horizontalAnchor?: HTMLElement): void {
		const entries = this.entries();
		const index = entries.findIndex(item => item.shape.id === id);
		if (index < 0 || this.context.workingCopy.isBusy) return;
		this.view.open(this.target(entries[index], index), anchor, horizontalAnchor);
	}

	update(entries: readonly ShapeEntry[], enabled: boolean): void {
		this.view.setVisible(enabled);
		if (!enabled) this.placement.clear();
		if (!enabled || !this.editor.presentedFrame && this.view.activeId && !this.view.activeId.startsWith('point:') && !entries.some(entry => entry.shape.id === this.view.activeId)) this.view.hide();
		this.view.layout();
		const { panX, panY, scale } = this.context.viewport;
		const remaining = new Set(this.markers.keys());
		const hidden = new Set<string>();
		let width: number | undefined;
		for (const { shape, world, ancestors } of entries) {
			if (shape.visible === false) hidden.add(shape.id);
			if (shape.commentsResolved || !shape.comments?.length || hidden.has(shape.id) || ancestors.some(id => hidden.has(id))) continue;
			const id = shape.id;
			remaining.delete(id);
			const label = localize('sessions.artifacts.slides.shapeComments', 'Shape comments ({0})', shape.comments.length);
			let marker = this.markers.get(id);
			if (!marker) {
				marker = this.markers.set(id, new Button(this.layer, {
					label, icon: Lxicon.shapeComment, iconOnly: true, presentation: 'secondary',
					onClick: () => {
						this.context.finishEditing();
						this.open(id, this.reveal(id));
					},
				}));
				marker.element.setAttribute('aria-haspopup', 'dialog');
			} else if (marker.label !== label) marker.label = label;
			const bounds = canvasBounds([world]);
			const right = panX + (bounds.x + bounds.width) * scale;
			const top = panY + bounds.y * scale;
			width ??= this.layer.clientWidth;
			marker.element.style.left = `clamp(4px, ${right - 12}px, 100% - 28px)`;
			marker.element.style.top = `max(4px, ${top - 34}px)`;
			marker.hidden = right < 0 || top + bounds.height * scale < 0 || right - bounds.width * scale > width;
		}
		if (enabled && !this.pages()) for (const pin of this.context.workingCopy.model.value.commentPins ?? []) {
			if (pin.thread.resolved) continue;
			const target = this.pointTarget(pin);
			const { id } = target;
			remaining.delete(id);
			let marker = this.markers.get(id);
			if (!marker) {
				marker = this.markers.set(id, new Button(this.layer, {
					label: localize('comments.at', 'Comments at {0}', target.label), icon: Lxicon.shapeComment, iconOnly: true, presentation: 'secondary',
					onClick: () => {
						const current = this.context.workingCopy.model.value.commentPins?.find(item => item.id === pin.id);
						if (current) this.view.open(this.pointTarget(current), this.markers.get(id)?.element);
					},
				}));
			}
			marker.element.style.left = panX + pin.point.x * scale - 12 + 'px';
			marker.element.style.top = panY + pin.point.y * scale - 12 + 'px';
		}
		for (const id of remaining) this.markers.deleteAndDispose(id);
	}
}
