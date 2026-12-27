import type { HomeEffectRenderer, HomeEffectSurface } from '@ash/sdk';
import { createSnow } from './snow.js';

export function createHomeEffect(surface: HomeEffectSurface): HomeEffectRenderer {
	const step = createSnow();
	return surface.scene({
		accelerateOnHighRefresh: true,
		update({ layout, delta, pointers, budget }) {
			return step(layout, delta, pointers, budget.maxParticles);
		},
	});
}
