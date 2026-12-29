import { addDisposableListener, Dimension, getWindow, h, isHTMLElement } from '../../../../base/browser/dom.js';
import { GlobalPointerMoveMonitor } from '../../../../base/browser/globalPointerMoveMonitor.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { ResizableHTMLElement } from '../../../../base/browser/ui/resizable/resizable.js';
import { toDisposable, type DisposableStore } from '../../../../base/common/lifecycle.js';
import type { ICodeEditor, IOverlayWidget } from '../../../../editor/browser/editorBrowser.js';
import { Position } from '../../../../editor/common/core/position.js';
import { ScrollType } from '../../../../editor/common/editorCommon.js';
import { localize } from '../../../../nls.js';
import type { ICommentThreadPresentation, ICommentThreadPresentationHost } from './commentThreadEditorWidget.js';
import { ReviewZone, type IReviewZoneComparison } from './commentThreadZoneWidget.js';
import { connector, placeThread, type FloatingPlacement } from './commentThreadFloatingWidgetLayout.js';

/** Floating discussions share editor coordinates, including scroll offsets and view zones. */
export class ReviewFloatingWidget implements ICommentThreadPresentation {
	readonly closeLabel = localize('comments.review.closeFloating', 'Close comments');
	private readonly placements = new Map<number, FloatingPlacement>();
	private readonly layouts = new Map<number, () => void>();
	private preferredWidth = 320;

	constructor(private readonly editor: ICodeEditor, private readonly comparison?: IReviewZoneComparison) { }

	revealLine(line: number): void {
		this.editor.revealLine(line, ScrollType.Immediate);
	}

	mount(line: number, panel: HTMLElement, resources: DisposableStore, host: ICommentThreadPresentationHost): boolean {
		const editor = this.editor;
		const document = panel.ownerDocument;
		const root = h(document, 'div', { className: 'ash-review-overlay' });
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		svg.setAttribute('aria-hidden', 'true');
		svg.append(path);
		root.append(svg);
		const surface = resources.add(new ResizableHTMLElement(root));
		surface.domNode.append(panel);
		panel.classList.add('ash-review-floating-panel');
		panel.setAttribute('role', 'dialog');
		const overlay: IOverlayWidget = {
			getId: () => 'comments.floating.' + line,
			getDomNode: () => root,
			getPosition: () => ({ preference: { top: 0, left: 0 } }),
		};
		editor.addOverlayWidget(overlay);
		for (const event of ['pointerdown', 'mousedown', 'contextmenu', 'wheel'] as const) {
			resources.add(addDisposableListener(root, event, event => event.stopPropagation()));
		}
		let width = this.preferredWidth;
		let height: number | undefined;
		let manual: { left: number; top: number; } | undefined;
		let dock: ReviewZone | undefined;
		const undock = () => {
			dock?.dispose();
			dock = undefined;
		};
		const layout = () => {
			const viewport = editor.getLayoutInfo();
			const model = editor.getModel();
			if (!model || line > model.getLineCount() || !viewport.width || !viewport.height) return;
			const position = editor.getScrolledVisiblePosition(new Position(line, model.getLineMaxColumn(line)));
			root.hidden = !position || position.top + position.height < 0 || position.top > viewport.height;
			if (!position || root.hidden) {
				if (this.placements.delete(line)) for (const [other, schedule] of this.layouts) if (other > line) schedule();
				return;
			}
			const anchor = { ...position, width: 0, left: Math.max(viewport.contentLeft, Math.min(position.left, viewport.width)) };
			const available = { width: Math.max(1, viewport.width - viewport.verticalScrollbarWidth), height: viewport.height };
			panel.style.width = Math.min(width, Math.max(1, available.width - 12)) + 'px';
			panel.style.height = height ? height + 'px' : 'auto';
			panel.style.maxHeight = Math.max(1, available.height - 12) + 'px';
			const desired = { width, height: height ?? panel.offsetHeight };
			const obstacles = [...this.placements].filter(([other]) => other < line).map(([, box]) => box);
			const box = placeThread(available, anchor, desired, obstacles, manual && { left: manual.left, top: manual.top + anchor.top });
			const old = this.placements.get(line);
			this.placements.set(line, box);
			surface.minSize = Dimension.Zero;
			surface.maxSize = new Dimension(Math.max(1, available.width - 12), Math.max(1, available.height - 12));
			surface.minSize = new Dimension(Math.min(surface.maxSize.width, 170), Math.min(surface.maxSize.height, 72));
			surface.layout(box.height, box.width);
			surface.domNode.style.left = box.left + 'px';
			surface.domNode.style.top = box.top + 'px';
			panel.style.height = box.height + 'px';
			path.setAttribute('d', connector(anchor, box));
			if (box.docked) {
				dock ??= new ReviewZone(editor, this.comparison, line, h(document, 'div'));
				dock.layout(Math.ceil(box.height + 12));
			} else undock();
			if (old?.top !== box.top || old?.height !== box.height || old?.width !== box.width || old.left !== box.left) {
				for (const [other, schedule] of this.layouts) if (other > line) schedule();
			}
		};
		const scheduler = resources.add(new AnimationFrameScheduler(getWindow(root), layout));
		const schedule = () => scheduler.schedule();
		this.layouts.set(line, schedule);
		const header = panel.querySelector('header')!;
		const monitor = resources.add(new GlobalPointerMoveMonitor());
		resources.add(addDisposableListener(header, 'pointerdown', event => {
			if (event.button !== 0 || isHTMLElement(event.target) && event.target.closest('button')) return;
			const box = this.placements.get(line);
			const anchor = editor.getScrolledVisiblePosition(new Position(line, 1));
			if (!box || !anchor) return;
			event.preventDefault();
			panel.focus({ preventScroll: true });
			monitor.startMonitoring(header, event.pointerId, event.buttons, move => {
				manual = { left: box.left + move.clientX - event.clientX, top: box.top - anchor.top + move.clientY - event.clientY };
				schedule();
			}, schedule, event.pointerType);
		}));
		resources.add(addDisposableListener(header, 'dblclick', () => {
			manual = undefined;
			height = undefined;
			width = this.preferredWidth = 320;
			schedule();
		}));
		resources.add(surface.onDidResize(event => {
			const box = this.placements.get(line);
			const anchor = editor.getScrolledVisiblePosition(new Position(line, 1));
			if (!box || !anchor) return;
			width = this.preferredWidth = event.dimension.width;
			height = event.dimension.height;
			manual = {
				left: box.left + (event.west ? box.width - width : 0),
				top: box.top - anchor.top + (event.north ? box.height - height : 0),
			};
			schedule();
		}));
		resources.add(observeResize(panel.querySelector<HTMLElement>('.ash-review-zone-body')!, schedule));
		resources.add(editor.onDidScrollChange(schedule));
		resources.add(editor.onDidLayoutChange(schedule));
		resources.add(editor.onWillChangeModel(() => host.dismiss(false)));
		resources.add(toDisposable(() => {
			this.layouts.delete(line);
			this.placements.delete(line);
			undock();
			editor.removeOverlayWidget(overlay);
			panel.classList.remove('ash-review-floating-panel');
			panel.removeAttribute('role');
			for (const key of ['width', 'height', 'max-height']) panel.style.removeProperty(key);
			for (const scheduleOther of this.layouts.values()) scheduleOther();
		}));
		layout();
		schedule();
		return true;
	}
}
