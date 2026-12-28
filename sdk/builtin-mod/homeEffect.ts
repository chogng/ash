import type { HomeEffectBounds, HomeEffectLayout, HomeEffectRenderer } from '@ash/sdk';
import type { HomeEffectEvent, HomeEffectReply } from '../../src/ash/workbench/services/extensions/browser/homeEffectProtocol.js';
import './homeEffect.css';

export interface HomeEffectConnection {
	attach(canvas: OffscreenCanvas, port: MessagePort): void;
	setHandles(handles: readonly HomeEffectBounds[]): void;
}

export type HomeEffectMount = (root: HTMLElement, connection: HomeEffectConnection) => HomeEffectRenderer;

interface SceneMount extends HomeEffectRenderer {
	layout(layout: HomeEffectLayout, transfer?: Transferable[]): void;
}

/** Shared by Worker-only effects and built-ins that add their own layers to the mount. */
export function mountScene(root: HTMLElement, connection: HomeEffectConnection): SceneMount {
	const createCanvas = () => {
		const canvas = root.ownerDocument.createElement('canvas');
		canvas.className = 'ash-mod-home-canvas';
		return canvas;
	};
	const primary = createCanvas();
	let current = primary;
	let alternate: HTMLCanvasElement | undefined;
	const { port1, port2 } = new MessageChannel();
	const post = (event: HomeEffectEvent, transfer?: Transferable[]) => {
		if (transfer) port1.postMessage(event, transfer);
		else port1.postMessage(event);
	};
	port1.onmessage = ({ data }: MessageEvent<HomeEffectReply>) => {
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
