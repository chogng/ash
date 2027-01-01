import { addDisposableListener, getWindow, h, stopEvent, svg } from '../../../../base/browser/dom.js';
import { isAncestorOfActiveElement } from '../../../../base/browser/focus.js';
import { GlobalPointerMoveMonitor } from '../../../../base/browser/globalPointerMoveMonitor.js';
import { StandardWheelEvent } from '../../../../base/browser/mouseEvent.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ArtifactPresentation } from '../../artifact/browser/artifactPresentation.js';
import { ArtifactPresentationToolbar } from '../../artifact/browser/artifactPresentationToolbar.js';
import { canvasExportBounds } from '../../canvas/browser/rendering/canvasRenderBounds.js';
import { CanvasStillView } from '../../canvas/browser/rendering/still/canvasStillView.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { type CanvasBounds, CanvasViewport } from '../../canvas/common/canvasGeometry.js';

/** The read-only scene has its own camera so exploring the board leaves the editor untouched. */
export class WhiteboardPresentation extends ArtifactPresentation {
	private readonly camera = this._register(new CanvasViewport());
	private readonly pan = this._register(new GlobalPointerMoveMonitor());
	private readonly scene: SVGSVGElement;
	private readonly still: CanvasStillView;
	private readonly scale: Button;
	private readonly percent = new Intl.NumberFormat(getNLSLanguage(), { style: 'percent', maximumFractionDigits: 1 });
	private bounds?: CanvasBounds;
	private shapes: readonly CanvasShape[] = [];
	private overview = false;
	private readonly repaint = this._register(new RunOnceScheduler(() => this.paint(), 100));
	private fitting = true;
	private width = 0;
	private height = 0;

	constructor(private readonly editor: CanvasEditorWidget, @IInstantiationService instantiation: IInstantiationService) {
		const owner = editor.domNode.ownerDocument;
		super(owner, {
			className: 'ash-whiteboard-free-preview',
			label: localize('sessions.artifacts.whiteboard.freePreview', 'Free preview'),
			focusEditor: () => editor.focus(),
		});
		this.domNode.setAttribute('aria-description', localize('sessions.artifacts.whiteboard.previewHelp', 'Drag or use the arrow keys to pan. Press + or - to zoom, 0 to fit the board and Escape to exit.'));
		const scene = this.scene = svg(owner, 'svg', { className: 'ash-whiteboard-preview-scene' });
		this.still = this._register(new CanvasStillView(scene));
		this.domNode.append(scene);
		const controls = h(owner, 'div');
		const zoom = (step: -1 | 1, label: string) => this._register(new Button(controls, {
			...defaultButtonStyles, size: 'small', iconOnly: true, label, title: label,
			icon: step < 0 ? Lxicon.remove : Lxicon.addLarge, onClick: () => this.zoom(step),
		}));
		zoom(-1, localize('sessions.shortcuts.zoomOut', 'Zoom out'));
		const fit = localize('sessions.artifacts.whiteboard.fit', 'Fit board to view');
		this.scale = this._register(new Button(controls, {
			...defaultButtonStyles, size: 'small', label: '', ariaLabel: fit, title: fit, onClick: () => this.fit(),
		}));
		zoom(1, localize('sessions.shortcuts.zoomIn', 'Zoom in'));
		this._register(instantiation.createInstance(ArtifactPresentationToolbar, this, controls, []));

		this._register(this.onDidChangeOpen(open => {
			if (open) {
				this.fitting = true;
				this.renderBoard();
			} else {
				this.pan.stopMonitoring(true);
				this.repaint.cancel();
				this.bounds = undefined;
				this.shapes = [];
				this.still.clear();
			}
		}));
		this._register(editor.workingCopy.model.onDidChange(() => { if (this.isOpen) this.renderBoard(); }));
		this._register(observeResize(scene, () => this.layout()));
		this._register(addDisposableListener(this.domNode, 'keydown', event => this.keyDown(event)));
		this._register(addDisposableListener(scene, 'pointerdown', event => {
			if (event.button !== 0 || this.pan.isMonitoring()) return;
			stopEvent(event);
			this.focus();
			let last = event;
			this.pan.startMonitoring(scene, event.pointerId, event.buttons, point => {
				this.camera.panBy(point.clientX - last.clientX, point.clientY - last.clientY);
				last = point;
				this.applyCamera(false);
			}, () => { }, event.pointerType);
		}));
		this._register(addDisposableListener(scene, 'wheel', event => {
			const wheel = new StandardWheelEvent(event);
			wheel.stop();
			if (wheel.ctrlKey || wheel.metaKey) {
				const rect = scene.getBoundingClientRect();
				this.camera.zoomByWheel({ x: event.clientX - rect.left, y: event.clientY - rect.top }, wheel.deltaY);
			} else this.camera.panBy(-wheel.deltaX, -wheel.deltaY);
			this.applyCamera(false);
		}, { passive: false }));
	}

	private renderBoard(): void {
		const { background, shapes } = this.editor.workingCopy.model.value;
		const visible = shapes.filter(shape => shape.visible !== false && shape.opacity !== 0);
		if (!visible.length) return this.close(isAncestorOfActiveElement(this.domNode));
		this.bounds = canvasExportBounds(visible);
		this.domNode.style.backgroundColor = background ?? '#ffffff';
		this.shapes = visible;
		this.overview = false;
		this.layout();
		this.paint();
	}

	// Pan the existing bitmap immediately. When magnification exceeds the
	// overview resolution, refine just the visible window after the gesture.
	private paint(): void {
		this.repaint.cancel();
		if (!this.bounds) return;
		const { scale, panX, panY } = this.camera;
		const density = getWindow(this.scene).devicePixelRatio;
		const fit = Math.min(this.camera.zoomLimits.max * density, 3840 / Math.max(this.bounds.width, this.bounds.height));
		if (!this.width || !this.height || scale * density <= fit) {
			if (!this.overview) this.still.show(this.shapes, this.editor.imageSources, this.bounds, fit);
			this.overview = true;
			return;
		}
		this.overview = false;
		const margin = 96;
		const window = {
			x: (-panX - margin) / scale, y: (-panY - margin) / scale,
			width: (this.width + 2 * margin) / scale, height: (this.height + 2 * margin) / scale,
		};
		this.still.show(this.shapes, this.editor.imageSources, window, Math.min(scale * density, 3840 / Math.max(window.width, window.height)));
	}

	private layout(): void {
		const { clientWidth: width, clientHeight: height } = this.scene;
		if (!this.bounds || !width || !height) return;
		this.camera.panBy((width - this.width) / 2, (height - this.height) / 2);
		this.width = width;
		this.height = height;
		if (this.fitting) this.fit();
		else this.applyCamera(false);
	}

	private fit(): void {
		if (!this.bounds || !this.width || !this.height) return;
		const margin = Math.min(32, this.width / 8, this.height / 8);
		this.camera.fitBounds(this.bounds, this.width, this.height, { x: margin, y: margin }, { min: 0, max: 1 });
		this.camera.zoomLimits.min = Math.min(0.1, this.camera.scale);
		this.applyCamera(true);
	}

	private zoom(step: -1 | 1): void {
		this.camera.zoomByStep({ x: this.width / 2, y: this.height / 2 }, step);
		this.applyCamera(false);
	}

	private applyCamera(fitting: boolean): void {
		this.fitting = fitting;
		this.repaint.schedule();
		const { panX, panY, scale } = this.camera;
		this.scene.setAttribute('viewBox', `${-panX / scale} ${-panY / scale} ${this.width / scale} ${this.height / scale}`);
		const label = this.percent.format(scale);
		if (this.scale.label !== label) {
			this.scale.label = label;
			this.scale.element.setAttribute('aria-description', localize('media.image.zoomValue', 'Zoom: {0}', label));
		}
	}

	private keyDown(event: KeyboardEvent): void {
		if (event.target !== this.domNode || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
		switch (event.key) {
			case '+': case '=': this.zoom(1); break;
			case '-': case '_': this.zoom(-1); break;
			case '0': this.fit(); break;
			case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown':
				this.camera.panByStep({
					x: event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0,
					y: event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0,
				});
				this.applyCamera(false);
				break;
			default: return;
		}
		stopEvent(event);
	}
}
