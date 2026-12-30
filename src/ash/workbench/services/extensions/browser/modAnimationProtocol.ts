import type { ModAnimationBounds, ModAnimationLayout, ModAnimationPointer } from '@ash/sdk';

// Shared by the workbench and the Worker. Keep this protocol independent of DOM elements.
export type HomeEffectTransfer = { readonly type: 'homeEffect'; readonly canvas: OffscreenCanvas; readonly port: MessagePort; };

export type ModAnimationEvent<Layout extends ModAnimationLayout> =
	| { type: 'alternateCanvas'; canvas?: OffscreenCanvas; }
	| { type: 'layout'; layout: Layout; }
	| { type: 'pointer'; pointer: ModAnimationPointer; }
	| { type: 'inputActivity'; }
	| { type: 'dispose'; };
export type ModAnimationReply =
	| { type: 'requestAlternateCanvas'; }
	| { type: 'showAlternateCanvas'; active: boolean; }
	| { type: 'handles'; handles: readonly ModAnimationBounds[]; };
