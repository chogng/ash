import type { ModSlot, ModView as SdkModView } from '@ash/sdk';
import type { ExtensionClientSource } from '../../../../platform/extensions/common/extensionHostApi.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { HomeEffectToggle } from '../common/extensionManifest.js';

export type HomeEffectTransfer = { readonly type: 'homeEffect'; readonly canvas: OffscreenCanvas; readonly port: MessagePort; };
export interface HomeEffectHost {
	attachHomeEffect(source: ExtensionClientSource, registrationId: string, canvas: OffscreenCanvas, port: MessagePort): void;
}
export interface ModHomeEffect {
	readonly label: string;
	readonly key: string;
	readonly toggle: HomeEffectToggle;
	attach(canvas: OffscreenCanvas, port: MessagePort): void;
}

export const modSlots = ['abovePrompt', 'besidePrompt', 'belowPrompt', 'pane', 'transcript', 'titlebar', 'sidebar', 'statusLine', 'toast', 'underlay'] as const satisfies readonly ModSlot[];
export type { ModSlot } from '@ash/sdk';

/** Only workbench code supplies mount points. Extensions send names and plain data. */
export type ModSlotMount = (element: HTMLElement, pane: HTMLElement) => IDisposable;

// The main thread supplies an empty action list for text-only bands.
export type ModView = Extract<SdkModView, { kind: 'scenes'; }>
	| (Extract<SdkModView, { kind: 'band'; }> & { readonly actions: NonNullable<SdkModView['actions']>; });
export type ModBandView = Extract<ModView, { kind: 'band'; }>;
export type ModBandUpdate = (view: ModBandView) => void;

export interface ModPlacement {
	readonly extensionId: string;
	readonly modId: string;
	readonly command: string;
	readonly view: ModView;
	readonly signal: AbortSignal;
	readonly action: (action: string) => void | Promise<void>;
	readonly dismiss: () => void;
}

export const IModSurfaceService = createServiceIdentifier<IModSurfaceService>('modSurfaceService');

/** Capture the invoking pane before a worker round trip. No document or session identity crosses the bridge. */
export interface IModSurfaceService {
	readonly _serviceBrand: undefined;
	registerHomeEffect(effect: ModHomeEffect): IDisposable;
	readonly slots: readonly ModSlot[];
	registerSlot(name: `host.${string}`, mount: ModSlotMount): IDisposable;
	capture(): (placement: ModPlacement) => Promise<void | ModBandUpdate>;
}
