import type { EditorOpenTarget } from '../../../services/editor/common/editorService.js';
import type { Event } from '../../../../base/common/event.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export interface IChatSessionItem {
	readonly resource: URI;
	readonly label: string;
	readonly projectId?: string;
	readonly updatedAt?: number;
}

export interface ChatSessionSync {
	readonly state: 'off' | 'waiting' | 'on';
	/** Changes whenever the account or the temporary tab changes. */
	readonly scope: string;
	readonly projectNavigation?: { readonly selected?: string; };
	readonly current?: { readonly sessionId: string; readonly messages: readonly ChatSessionMessage[]; };
}

export interface ChatSessionCatalog {
	readonly sync?: ChatSessionSync;
	readonly items: readonly IChatSessionItem[];
	readonly projects: readonly { readonly id: string; readonly title: string; }[];
	readonly models: readonly { readonly id: string; readonly title: string; }[];
}

export interface ChatSessionMessage {
	readonly id: string;
	readonly role: 'user' | 'assistant';
	readonly text: string;
}

export interface ChatSessionRequest {
	readonly text: string;
	readonly sessionId?: string;
	readonly projectId?: string;
	readonly modelId?: string;
}

export interface IChatSessionConnection {
	/** Each authorization has a distinct lifetime. An absent scope forbids provider calls. */
	readonly scope: IObservable<string | undefined>;
	connect(): Promise<boolean>;
}

export interface ChatArchiveFile {
	readonly size: number;
	slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer>; };
}

export interface IChatSessionArchive {
	/** Local snapshots never go back to the service. Only explicit navigation opens a website. */
	location(sessionId: string | undefined, signal: AbortSignal): Promise<URL>;
	replace(files: readonly ChatArchiveFile[], signal: AbortSignal): Promise<number>;
	clear(signal: AbortSignal): Promise<void>;
}

/** Activate the provider's chat and open its browser group only after consent. */
export type OpenChatBrowser = (create: (target: EditorOpenTarget) => Promise<void>) => Promise<void>;

/** The catalog follows the provider registration. Content is resolved separately by resource. */
export interface IChatSessionItemController {
	readonly id: string;
	readonly chatSessionType: string;
	readonly title: string;
	readonly icon: Icon;
	readonly connection?: IChatSessionConnection;
	readonly archive?: IChatSessionArchive;
	readonly catalog: IObservable<ChatSessionCatalog>;
	readonly items: readonly IChatSessionItem[];
	readonly onDidChangeChatSessionItems: Event<void>;
	readonly openProject?: (projectId: string, signal: AbortSignal) => Promise<void>;
	readonly setSync?: (enabled: boolean, signal: AbortSignal, open: OpenChatBrowser) => Promise<void>;
	refresh(signal: AbortSignal): Promise<void>;
	clear(): void;
}

export interface IChatSession extends IDisposable {
	readonly sessionResource: URI;
	readonly onWillDispose: Event<void>;
	readonly onDidChange: Event<void>;
	readonly history: readonly ChatSessionMessage[];
	readonly isInProgress: boolean;
	readonly requestHandler?: (request: Omit<ChatSessionRequest, 'sessionId'>, signal?: AbortSignal) => Promise<void>;
	applySnapshot?(messages: readonly ChatSessionMessage[]): void;
	interrupt(): void;
}

export interface IChatSessionContentProvider {
	provideChatSessionContent(sessionResource: URI, signal: AbortSignal): Promise<IChatSession>;
}

export const IChatSessionsService = createServiceIdentifier<IChatSessionsService>('chatSessionsService');

export interface IChatSessionsService {
	readonly itemControllers: IObservable<readonly IChatSessionItemController[]>;
	registerChatSessionItemController(chatSessionType: string, controller: IChatSessionItemController): IDisposable;
	registerChatSessionContentProvider(scheme: string, provider: IChatSessionContentProvider): IDisposable;
	getOrCreateChatSession(sessionResource: URI, signal: AbortSignal): Promise<IChatSession>;
}
