import type { ModAnimationAlternateCanvas, ModAnimationBounds, ModAnimationLayout, ModAnimationRenderer, ModAnimationSurface } from '@ash/sdk';
import type { ModAnimationEvent, ModAnimationReply } from '../../../services/extensions/browser/modAnimationProtocol.js';
import { createAnimationRenderer } from './animationRenderer.js';
import { createAnimationScene } from './animationScene.js';

/** Each connection owns its renderer, private port and optional second canvas. */
export function connectAnimationSurface<Layout extends ModAnimationLayout>(
	canvas: OffscreenCanvas,
	port: MessagePort,
	createRenderer: (surface: ModAnimationSurface<Layout>) => ModAnimationRenderer<Layout>,
	options?: {
		getMask?(layout: Layout): ModAnimationBounds | undefined;
		onDispose?(): void;
	},
): () => void {
	let alternate: Promise<ModAnimationAlternateCanvas | undefined> | undefined;
	let resolveAlternate: ((value: ModAnimationAlternateCanvas | undefined) => void) | undefined;
	const reply = (message: ModAnimationReply) => port.postMessage(message);
	const close = () => {
		resolveAlternate?.(undefined);
		resolveAlternate = undefined;
		alternate = Promise.resolve(undefined);
		port.onmessage = null;
		port.close();
	};
	let renderer: ModAnimationRenderer<Layout> | undefined;
	try {
		const surface: ModAnimationSurface<Layout> = {
			canvas,
			scene: scene => surface.animate(createAnimationScene(scene)),
			animate: animation => createAnimationRenderer(surface, animation, options?.getMask),
			getAlternateCanvas: () => alternate ??= new Promise<ModAnimationAlternateCanvas | undefined>(resolve => {
				resolveAlternate = resolve;
				reply({ type: 'requestAlternateCanvas' });
			}),
			setHandles: handles => reply({ type: 'handles', handles }),
		};
		renderer = createRenderer(surface);
	} catch (error) {
		close();
		throw error;
	}
	const detach = () => {
		if (!renderer) return;
		const current = renderer;
		renderer = undefined;
		close();
		try { current.dispose(); }
		finally { options?.onDispose?.(); }
	};
	port.onmessage = ({ data }: MessageEvent<ModAnimationEvent<Layout>>) => {
		if (!renderer) return;
		switch (data.type) {
			case 'alternateCanvas':
				resolveAlternate?.(data.canvas && {
					canvas: data.canvas,
					setActive: active => reply({ type: 'showAlternateCanvas', active }),
				});
				resolveAlternate = undefined;
				break;
			case 'layout': renderer.layout(data.layout); break;
			case 'pointer': renderer.pointer(data.pointer); break;
			case 'inputActivity': renderer.inputActivity?.(); break;
			case 'dispose': detach(); break;
		}
	};
	return detach;
}
