import type { IDimension } from '../../../../base/browser/dom.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IObservable, IReader } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize2 } from '../../../../nls.js';
import type { ChatMessagePresentation } from '../../../../workbench/contrib/chat/browser/chat.js';
import type { INewChatViewOptions, NewChatView } from '../../chat/browser/chatView.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import type { ChatAgent } from '../../../../workbench/services/chat/common/chatService.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';

export const botsResource = URI.from({ scheme: 'ash-bots', path: '/page' });
export const botsTitle = localize2('sessions.bots.title', 'Bots');

export interface IBotThread extends IActiveSessionThread {
	readonly label: string;
	readonly detail: string;
}

export interface IBotNavigation extends IDisposable {
	readonly threads: IObservable<readonly IBotThread[]>;
	readonly selection: IObservable<IBotThread | undefined>;
	readonly preview: IObservable<IActiveSessionThread | undefined>;
	select(thread: IActiveSessionThread): void;
}

export interface IBotHost {
	readonly id: string;
	readonly body: HTMLElement;
	readonly conversation: HTMLElement;
	readonly visible: IObservable<boolean>;
	readonly navigation?: IBotNavigation;
	getChat(): NewChatView | undefined;
	runAction<T>(action: (isCurrent: () => boolean, token: CancellationToken) => Promise<T>, submission?: { readonly signal?: AbortSignal; }): Promise<T | undefined>;
}

/** The host owns the chat widget, its draft-to-thread transition and all participant chrome. */
export interface IBotConversation extends Pick<INewChatViewOptions, 'model' | 'selection' | 'requestHandler' | 'input' | 'createNewSession'> {
	readonly label?: string;
	readonly assistantName?: string;
	readonly getReferences?: ChatMessagePresentation['getReferences'];
}

export interface IBotPageState {
	readonly conversation: IBotConversation;
	readonly welcome?: string;
}

export interface IBotBehavior extends IDisposable {
	readState(reader: IReader): IBotPageState;
	clearDetail?(): void;
	layout?(dimension: IDimension): void;
	getAccessibleDetail?(focused: Element | null): string | undefined;
}

export type BotSessionTarget = Awaited<ReturnType<ISessionsManagementService['resolveNewSessionTarget']>>;

export function botDraftId(id: string): string { return botsResource.with({ fragment: id }).toString(); }

export function botDraftSelection(id: string, title: string, providerId?: string): IBotConversation['selection'] {
	return {
		kind: 'untitled', session: {
			untitledSessionId: botDraftId(id), kind: 'code', title, providerId,
			workspace: { type: 'current' }, model: undefined, agent: undefined,
		}
	};
}

interface IBotProfile {
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly icon: Icon;
	readonly avatar?: string;
	readonly collection?: boolean;
	readonly help?: string;
	readonly prompts?: readonly { readonly label: string; readonly text: string; }[];
	readonly navigation?: new (...services: any[]) => IBotNavigation;
}

/** A catalog role gets the standard conversation behavior. Specialized Bots supply a capability instead. */
export type IBotDescriptor = IBotProfile & (
	| { readonly agent: ChatAgent; readonly pickAgent?: undefined; readonly behavior?: undefined; }
	| { readonly agent?: undefined; readonly pickAgent: (services: ServicesAccessor, target: BotSessionTarget, token: CancellationToken) => Promise<ChatAgent | undefined>; readonly behavior?: undefined; }
	| { readonly agent?: undefined; readonly pickAgent?: undefined; readonly behavior: new (host: IBotHost, ...services: any[]) => IBotBehavior; }
);

export type IBotEntry = Omit<IBotDescriptor, 'navigation'> & { readonly navigation?: IBotNavigation; };

const bots = new Map<string, IBotDescriptor>();

/** Built-in features register before Sessions creates its Bots view state. */
export const BotRegistry = {
	register(descriptor: IBotDescriptor): void {
		if (bots.has(descriptor.id)) {
			throw new Error(`Bot '${descriptor.id}' is already registered`);
		}
		bots.set(descriptor.id, descriptor);
	},
	getBots(): Iterable<IBotDescriptor> {
		return bots.values();
	},
};
