import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { derived, observableValue, type IObservable, type IReader, type ITransaction } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IChat, ISession } from '../common/session.js';
import type { SessionsViewSelection } from './visibleSessions.js';

export interface ISessionBinding {
	readonly content: IObservable<SessionHostContent>;
	readonly id: string;
	readonly selection: IObservable<SessionsViewSelection | undefined>;
	readonly session: IObservable<ISession | undefined>;
	readonly chat: IObservable<IChat | undefined>;
	readonly chatResource: IObservable<URI | undefined>;
}

/** The main host keeps its identity across changes to the selected conversation. */
export const ISessionHost = createServiceIdentifier<ISessionHost>('sessionHost');

export interface ISessionHost extends ISessionBinding {
	readonly _serviceBrand: undefined;
	readonly kind: 'mainWindow' | 'editor' | 'chatWindow';
	/** A dedicated chat window owns its host for the lifetime of this window ID. */
	readonly windowId?: number;
}

export type SessionHostContent =
	| { readonly kind: 'chat'; readonly session: ISession; readonly chat: IChat; }
	| { readonly kind: 'newSession'; readonly session: ISession; }
	| { readonly kind: 'loading' | 'empty'; };

function contentOf(source: Pick<ISessionBinding, 'selection' | 'session' | 'chat'>): IObservable<SessionHostContent> {
	return derived(reader => {
		const selection = source.selection.read(reader);
		if (!selection) return { kind: 'empty' } as const;
		const session = source.session.read(reader);
		if (session && selection.kind === 'untitled') return { kind: 'newSession', session } as const;
		const chat = source.chat.read(reader);
		return session && chat ? { kind: 'chat', session, chat } as const : { kind: 'loading' } as const;
	});
}

/** A pane keeps its identity while its session, selected chat or draft changes. */
export class SessionBinding implements ISessionBinding {
	readonly id = generateUuid();
	readonly content = contentOf(this);
	readonly selection = observableValue<SessionsViewSelection | undefined>(this, undefined);
	readonly session = derived(reader => {
		const selection = this.selection.read(reader);
		if (selection?.kind === 'session') return selection.active.session;
		return selection && this.draft(selection.session.untitledSessionId);
	});
	readonly chat = derived(reader => {
		const selection = this.selection.read(reader);
		const session = this.session.read(reader);
		if (!session) return undefined;
		if (selection?.kind !== 'session') return session.mainChat.read(reader);
		return session.chats.read(reader).find(chat => chat.threadId === selection.active.threadId);
	});
	readonly chatResource = this.chat.map(chat => chat?.resource);

	constructor(private readonly draft: (id: string) => ISession | undefined) { }

	show(selection: SessionsViewSelection | undefined, tx?: ITransaction): void {
		this.selection.set(selection, tx);
	}
}

export class SessionEditorHost extends SessionBinding implements ISessionHost {
	declare readonly _serviceBrand: undefined;
	readonly kind = 'editor';
}

export class SessionChatWindowHost extends SessionBinding implements ISessionHost {
	declare readonly _serviceBrand: undefined;
	readonly kind = 'chatWindow';

	constructor(readonly windowId: number, draft: (id: string) => ISession | undefined) {
		super(draft);
	}
}

/** The Agent Window selects a grid pane and the editor window selects a Chat tab. */
export class MainWindowSessionHost implements ISessionHost {
	declare readonly _serviceBrand: undefined;
	readonly id = generateUuid();
	readonly content = contentOf(this);
	readonly kind = 'mainWindow';
	readonly selection;
	readonly session;
	readonly chat;
	readonly chatResource;

	constructor(activePane: IObservable<ISessionBinding | undefined>) {
		this.selection = derived(reader => activePane.read(reader)?.selection.read(reader));
		this.session = derived(reader => activePane.read(reader)?.session.read(reader));
		this.chat = derived(reader => activePane.read(reader)?.chat.read(reader));
		this.chatResource = this.chat.map(chat => chat?.resource);
	}
}

export const ISessionHostService = createServiceIdentifier<ISessionHostService>('sessions.uiHostService');

export interface ISessionHostService {
	readonly _serviceBrand: undefined;
	readonly hosts: IObservable<readonly ISessionHost[]>;
	registerHost(host: ISessionHost, element?: HTMLElement): IDisposable;
	/** Floating editor windows share the main window's host. Unknown windows have no host. */
	getHostOfWindow(windowId: number, reader?: IReader): ISessionHost | undefined;
	getFocusedHost(): ISessionHost | undefined;
}
