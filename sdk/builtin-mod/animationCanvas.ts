import type { ModAnimationBounds, ModAnimationLayout, ModAnimationRenderer } from '@ash/sdk';
import type { ModAnimationEvent, ModAnimationReply } from '../../src/ash/workbench/services/extensions/browser/modAnimationProtocol.js';
import './animationCanvas.css';

export interface AnimationConnection {
	attach(canvas: OffscreenCanvas, port: MessagePort): void;
	setHandles(handles: readonly ModAnimationBounds[]): void;
}

export type AnimationMount<Layout extends ModAnimationLayout = ModAnimationLayout> = (root: HTMLElement, connection: AnimationConnection) => ModAnimationRenderer<Layout>;

export interface AnimationCanvas<Layout extends ModAnimationLayout> extends ModAnimationRenderer<Layout> {
	layout(layout: Layout, transfer?: Transferable[]): void;
}

/** Transfer one primary canvas and lazily swap in an alternate on the same port. */
export function mountAnimationCanvas<Layout extends ModAnimationLayout = ModAnimationLayout>(root: HTMLElement, connection: AnimationConnection, className?: string): AnimationCanvas<Layout> {
	const createCanvas = () => {
		const canvas = root.ownerDocument.createElement('canvas');
		canvas.className = 'ash-mod-animation-canvas';
		if (className) canvas.classList.add(className);
		return canvas;
	};
	const primary = createCanvas();
	let current = primary;
	let alternate: HTMLCanvasElement | undefined;
	const { port1, port2 } = new MessageChannel();
	const post = (event: ModAnimationEvent<Layout>, transfer?: Transferable[]) => {
		if (transfer) port1.postMessage(event, transfer);
		else port1.postMessage(event);
	};
	port1.onmessage = ({ data }: MessageEvent<ModAnimationReply>) => {
		switch (data?.type) {
			case 'requestAlternateCanvas': {
				if (alternate) return;
				const next = createCanvas();
				try {
					const canvas = next.transferControlToOffscreen();
					post({ type: 'alternateCanvas', canvas }, [canvas]);
					alternate = next;
				} catch {
					post({ type: 'alternateCanvas' });
				}
				break;
			}
			case 'showAlternateCanvas': {
				const next = data.active ? alternate : primary;
				if (next && next !== current) {
					current.replaceWith(next);
					current = next;
				}
				break;
			}
			case 'handles': connection.setHandles(data.handles); break;
		}
	};
	try {
		connection.attach(primary.transferControlToOffscreen(), port2);
	} catch (error) {
		port1.close();
		port2.close();
		throw error;
	}
	root.append(primary);
	return {
		layout(layout, transfer) { post({ type: 'layout', layout }, transfer); },
		pointer(pointer) { post({ type: 'pointer', pointer }); },
		inputActivity() { post({ type: 'inputActivity' }); },
		dispose() {
			port1.onmessage = null;
			post({ type: 'dispose' });
			port1.close();
			current.remove();
		},
	};
}
