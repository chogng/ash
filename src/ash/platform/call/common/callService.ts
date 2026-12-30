import type { Event } from '../../../base/common/event.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export type CallDeployment = { readonly type: 'local'; } | { readonly type: 'server'; readonly url: string; readonly administrator: string; } | { readonly type: 'invitation'; readonly url: string; readonly credential: string; };
/** A reference to an independently authorized document, without contents or credentials. */
export interface CallDocument {
	readonly serverUrl: string;
	readonly roomId: string;
	readonly schemaId: string;
	readonly contentType: string;
	readonly title: string;
}
export interface CallState {
	readonly channelId?: string;
	readonly connection: 'connecting' | 'connected' | 'reconnecting' | 'ended' | 'failed';
	readonly muted: boolean;
	readonly deafened: boolean;
	readonly microphoneAllowed: boolean;
	readonly canManage: boolean;
	readonly screenSharing: boolean;
	readonly screenAllowed: boolean;
	readonly participants: readonly { readonly id: string; readonly muted: boolean; }[];
	readonly documents: readonly CallDocument[];
	readonly error: string | null;
}
export interface CallInvitation { readonly url: string; readonly credential: string; }
export type ScreenTarget = { readonly type: 'display' | 'window'; readonly id: string; }
	| { readonly type: 'renderer'; readonly id: { readonly session: string; readonly width: number; readonly height: number; }; };
export interface ScreenSource { readonly target: ScreenTarget; readonly title: string; readonly width: number; readonly height: number; }
export interface ScreenChunk {
	readonly data: Uint8Array<ArrayBuffer>;
	readonly sequence: number;
	readonly key: boolean;
	readonly rotation: number;
}
export type ScreenFrame = { readonly trackId: string; readonly participantId: string } & (
	| { readonly data: Uint8Array<ArrayBuffer>; readonly chunks?: undefined }
	| { readonly chunks: readonly ScreenChunk[]; readonly data?: undefined }
);
export interface ICallService {
	readonly _serviceBrand: undefined;
	readonly canStart?: boolean;
	readonly onDidChange: Event<void>;
	readonly onDidChangeScreens: Event<void>;
	readonly screens: readonly ScreenFrame[];
	readonly screenError: string | undefined;
	readonly state: CallState | undefined;
	start(deployment: CallDeployment): Promise<void>;
	mute(muted: boolean): Promise<void>;
	deafen(deafened: boolean): Promise<void>;
	selectDevice(): Promise<void>;
	screenSources(): Promise<readonly ScreenSource[]>;
	shareScreen(target: ScreenTarget, fps?: number): Promise<void>;
	stopScreenShare(): Promise<void>;
	invite(): Promise<CallInvitation>;
	shareDocument(document: CallDocument): Promise<void>;
	unshareDocument(document: CallDocument): Promise<void>;
	leave(): Promise<void>;
	end(): Promise<void>;
}
export const ICallService = createServiceIdentifier<ICallService>('callService');
