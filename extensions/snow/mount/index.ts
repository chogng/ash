import { mountScene, type HomeEffectMount } from '../../../sdk/builtin-mod/homeEffect.js';
import type { SnowLayout } from '../browser/snowSurface.js';
import './snow.css';

export const mountHomeEffect: HomeEffectMount = (root, connection) => {
	const scene = mountScene(root, connection);
	const slot = root.parentElement!;
	const card = slot.querySelector('.ash-sessions-chat-input-card');
	if (!card) return scene;

	// The simulation requests its persistent bottom layer only after snow reaches the ground.
	const { port1, port2 } = new MessageChannel();
	let groundPort: MessagePort | undefined = port2;
	let ground: HTMLCanvasElement | undefined;
	let bank: HTMLCanvasElement | undefined;
	port1.onmessage = () => {
		const element = root.ownerDocument.createElement('canvas');
		element.className = 'ash-snow-ground';
		element.height = 1;
		element.hidden = !!bank?.hidden;
		try {
			const canvas = element.transferControlToOffscreen();
			port1.postMessage(canvas, [canvas]);
			ground = element;
			root.append(element);
		} catch {
			port1.postMessage(null);
		} finally {
			port1.close();
		}
	};
	let unavailable = false;
	return {
		...scene,
		layout(layout) {
			const hidden = !layout.visible || layout.reducedMotion;
			if (ground && ground.hidden !== hidden) ground.hidden = hidden;
			if (unavailable || hidden) {
				if (bank && !bank.hidden) {
					bank.hidden = true;
					slot.classList.remove('ash-has-snow-bank');
				}
				scene.layout(layout);
				return;
			}
			let canvas: OffscreenCanvas | undefined;
			if (!bank) {
				const element = root.ownerDocument.createElement('canvas');
				element.className = 'ash-snow-bank';
				try {
					canvas = element.transferControlToOffscreen();
				} catch {
					// Keep the plain drift on the background if transfer is unavailable.
					unavailable = true;
					scene.layout(layout);
					return;
				}
				bank = element;
				root.append(bank);
			}
			if (canvas || bank.hidden) {
				bank.hidden = false;
				slot.classList.add('ash-has-snow-bank');
			}
			const frame: SnowLayout = { ...layout, ...positionSnow(slot, card, bank, layout), bankCanvas: canvas, groundPort };
			scene.layout(frame, canvas && groundPort ? [canvas, groundPort] : undefined);
			groundPort = undefined;
		},
		dispose() {
			port1.onmessage = null;
			port1.close();
			groundPort?.close();
			ground?.remove();
			bank?.remove();
			slot.classList.remove('ash-has-snow-bank');
			scene.dispose();
		},
	};
};

function positionSnow(slot: HTMLElement, card: Element, bank: HTMLCanvasElement, layout: SnowLayout) {
	const { composer } = layout;
	const box = card.getBoundingClientRect();
	const style = slot.ownerDocument.defaultView!.getComputedStyle(card);
	// Stay inside the input's padding and leave the welcome text clear.
	const below = Math.min(9, parseFloat(style.paddingTop) || 0);
	let above = Math.min(64, composer.y);
	let bottom = box.bottom;
	for (const item of slot.querySelectorAll('.ash-chat-welcome > *, .ash-sessions-native-chat-welcome-heading, .ash-sessions-chat-tip-slot:not(:empty):not([inert]), .ash-chat-input-stack-slot, .ash-chat-prompt-starters, .ash-chat-prompt-starter-panel, [data-mod-slot="belowPrompt"]')) {
		if (item === card) continue;
		const rect = item.getBoundingClientRect();
		if (!rect.width || !rect.height) continue;
		bottom = Math.max(bottom, rect.bottom);
		if (rect.top < box.top && rect.right > box.left && rect.left < box.right) {
			above = Math.min(above, box.top - rect.bottom - 4);
		}
	}
	above = Math.max(0, Math.floor(above));
	const x = composer.x - 4, y = composer.y - above;
	const width = composer.width + 8, height = above + below;
	bank.style.left = x + 'px';
	bank.style.top = y + 'px';
	bank.style.width = width + 'px';
	bank.style.height = height + 'px';
	return {
		bank: { x, y, width, height, radius: parseFloat(style.borderTopLeftRadius) || 0 },
		belowContent: Math.max(0, layout.height - composer.y - (bottom - box.top)),
	};
}
