import { h, type IDimension } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { canvasBounds, type CanvasBounds } from '../../canvasEditor/common/canvasGeometry.js';
import type { ICanvasEditor } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { CanvasTool } from '../../canvasEditor/common/canvasKinds.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { canvasLinkFrames, interactionOwner, type InteractionFrame } from '../../canvasEditor/common/model/canvasInteractions.js';

export function isInteractive(shape: CanvasShape): boolean {
	if (shape.visible === false || shape.opacity === 0) return false;
	if (shape.interactions?.length || shape.flowStart || (shape.overflowDirection && shape.overflowDirection !== 'none')) return true;
	if (shape.kind === 'text') return !!shape.textLink || !!shape.textRuns?.some(run => run.style.textLink);
	return (shape.kind === 'frame' || shape.kind === 'group') && shape.children.some(isInteractive);
}

export function playbackStart(context: ICanvasEditor, frames: readonly InteractionFrame[]): InteractionFrame | undefined {
	const id = context.selection.ids.values().next().value;
	const selected = id && interactionOwner(context.workingCopy.model.value.shapes, id);
	if (selected && frames.includes(selected)) return selected;
	return frames.find(frame => frame.flowStart) ?? frames.find(isInteractive) ?? frames[0];
}

export function frameOnCanvas(frame: InteractionFrame, viewport: ICanvasEditor['viewport']) {
	const { panX, panY, scale } = viewport;
	return { x: panX + frame.x * scale, y: panY + frame.y * scale, width: frame.width * scale, height: frame.height * scale, rotation: frame.rotation };
}

/** Keep the controls upright and within reach when the top or right edge is offscreen. */
export function positionFrameControls(element: HTMLElement, bounds: CanvasBounds): void {
	const right = Math.max(4, bounds.x + bounds.width);
	// Translate by the actual control width, including borders and all playback actions.
	element.style.left = `min(${right}px, 100% - 4px)`;
	element.style.transform = `translateX(max(-100%, ${4 - right}px))`;
	element.style.top = `max(4px, ${bounds.y}px - var(--ash-toolbar-actionSize) - 6px)`;
}

export class ArtboardPlayButtons extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly buttons = this._register(new DisposableMap<string, Button>());
	private size: IDimension | undefined;
	private frames: readonly InteractionFrame[] = [];

	constructor(private readonly context: ICanvasEditor, private readonly play: (id: string) => void) {
		super();
		this.domNode = h(context.ownerDocument, 'div', { className: 'ash-artboard-play-buttons' });
		this._register(observeElementSize(this.domNode, size => {
			this.size = size;
			this.layout();
		}));
	}

	public update(shapes: readonly CanvasShape[]): void {
		this.frames = this.context.currentTool === CanvasTool.Select ? canvasLinkFrames(shapes) : [];
		this.layout();
	}

	private layout(): void {
		const visible = new Set<string>();
		for (const [index, frame] of this.frames.entries()) {
			if (!isInteractive(frame)) continue;
			const bounds = canvasBounds([frameOnCanvas(frame, this.context.viewport)]);
			const right = bounds.x + bounds.width;
			if (this.size && (bounds.x >= this.size.width || right <= 0 || bounds.y >= this.size.height || bounds.y + bounds.height <= 0)) continue;
			const id = frame.id;
			visible.add(id);
			const name = frame.name || frame.flowStart || localize('sessions.design.interactions.screenNumber', 'Screen {0}', index + 1);
			const label = localize('sessions.design.interactions.playFrame', 'Play {0} on canvas', name);
			const button = this.buttons.get(id) ?? this.buttons.set(id, new Button(this.domNode, {
				icon: Lxicon.play, label, title: label, iconOnly: true, size: 'small',
				onClick: () => this.play(id),
			}));
			if (button.label !== label) {
				button.label = label;
				button.setTitle(label);
			}
			positionFrameControls(button.element, bounds);
		}
		for (const id of this.buttons.keys()) {
			if (!visible.has(id)) this.buttons.deleteAndDispose(id);
		}
	}
}
