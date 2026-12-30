import type { HomeEffectLayout } from '@ash/sdk';
import { mountAnimationCanvas, type AnimationCanvas, type AnimationConnection, type AnimationMount } from './animationCanvas.js';

export type HomeEffectConnection = AnimationConnection;
export type HomeEffectMount = AnimationMount<HomeEffectLayout>;

export function mountScene(root: HTMLElement, connection: HomeEffectConnection): AnimationCanvas<HomeEffectLayout> {
	return mountAnimationCanvas<HomeEffectLayout>(root, connection, 'ash-mod-home-canvas');
}
