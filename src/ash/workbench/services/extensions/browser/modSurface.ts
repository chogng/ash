import type { HomeEffectBounds, HomeEffectLayout, HomeEffectPointer } from '@ash/sdk';
import type { ExtensionClientSource } from '../../../../platform/extensions/common/extensionHostApi.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { HomeEffectToggle } from '../common/extensionManifest.js';

export type HomeEffectTransfer = { readonly type: 'homeEffect'; readonly canvas: OffscreenCanvas; readonly port: MessagePort; };
export type HomeEffectEvent =
	| { type: 'layout'; layout: HomeEffectLayout; }
	| { type: 'pointer'; pointer: HomeEffectPointer; }
	| { type: 'inputActivity'; }
	| { type: 'dispose'; };
export type HomeEffectHandles = { handles: readonly HomeEffectBounds[]; };

export interface HomeEffectHost {
	attachHomeEffect(source: ExtensionClientSource, registrationId: string, canvas: OffscreenCanvas, port: MessagePort): void;
}
export interface ModHomeEffect {
	readonly key: string;
	readonly toggle: HomeEffectToggle;
	attach(canvas: OffscreenCanvas, port: MessagePort): void;
}

export const modSlots = ['abovePrompt', 'besidePrompt', 'belowPrompt', 'pane', 'transcript', 'titlebar', 'sidebar', 'statusLine', 'toast', 'underlay'] as const;
export type ModSlot = typeof modSlots[number] | `host.${string}`;

/** Only workbench code supplies mount points. Extensions send names and plain data. */
export type ModSlotMount = (element: HTMLElement, pane: HTMLElement) => IDisposable;

export type ModView = { readonly id: string; readonly title: string; } & (
	| { readonly kind: 'band'; readonly slot?: ModSlot; readonly text?: string; readonly actions: readonly { id: string; label: string; }[]; }
	| { readonly kind: 'scenes'; readonly slot?: 'abovePrompt'; readonly source: 'all' | 'mod'; readonly query?: string; }
);

export interface ModPlacement {
	readonly extensionId: string;
	readonly modId: string;
	readonly command: string;
	readonly view: ModView;
	readonly signal: AbortSignal;
	readonly action: (action: string) => void;
	readonly dismiss: () => void;
}

export const IModSurfaceService = createServiceIdentifier<IModSurfaceService>('modSurfaceService');

/** Capture the invoking pane before a worker round trip. No document or session identity crosses the bridge. */
export interface IModSurfaceService {
	registerHomeEffect(effect: ModHomeEffect): IDisposable;
	readonly slots: readonly ModSlot[];
	registerSlot(name: `host.${string}`, mount: ModSlotMount): IDisposable;
	capture(): (placement: ModPlacement) => Promise<void>;
}
