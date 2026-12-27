import type { HomeEffectBounds, HomeEffectLayout, HomeEffectPointer } from '@ash/sdk';

// Shared by the workbench and the Worker. Keep this protocol independent of DOM elements.
export type HomeEffectTransfer = { readonly type: 'homeEffect'; readonly canvas: OffscreenCanvas; readonly port: MessagePort; };
export type HomeEffectEvent =
	| { type: 'alternateCanvas'; canvas?: OffscreenCanvas; }
	| { type: 'layout'; layout: HomeEffectLayout; }
	| { type: 'pointer'; pointer: HomeEffectPointer; }
	| { type: 'inputActivity'; }
	| { type: 'dispose'; };
export type HomeEffectReply =
	| { type: 'requestAlternateCanvas'; }
	| { type: 'showAlternateCanvas'; active: boolean; }
	| { type: 'handles'; handles: readonly HomeEffectBounds[]; };
