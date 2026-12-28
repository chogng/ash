import type { HomeEffectRenderer, HomeEffectSurface } from '@ash/sdk';
import { createSnow } from './snow.js';
import type { SnowLayout } from './snowSurface.js';

export function createHomeEffect(surface: HomeEffectSurface): HomeEffectRenderer {
	const { step, cover, ground } = createSnow();
	const scene = surface.scene({
		accelerateOnHighRefresh: true,
		update({ layout, delta, pointers, budget, scale }) {
			return step(layout, delta, pointers, budget.maxParticles, scale);
		},
	});
	return {
		...scene,
		layout({ bankCanvas, groundPort, ...layout }: SnowLayout) {
			// Consume the one-time transfer even if a newer layout arrives before the first frame.
			if (bankCanvas) cover.attach(bankCanvas);
			if (groundPort) ground.connect(groundPort);
			scene.layout(layout);
		},
		dispose() {
			ground.dispose();
			scene.dispose();
		},
	};
}
