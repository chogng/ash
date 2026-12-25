import { derived, observableValue, type IObservable, type ITransaction } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IChat, ISession } from '../common/session.js';
import type { SessionsViewSelection } from './visibleSessions.js';

interface ISessionBinding {
	readonly id: string;
	readonly selection: IObservable<SessionsViewSelection | undefined>;
	readonly session: IObservable<ISession | undefined>;
	readonly chat: IObservable<IChat | undefined>;
	readonly chatResource: IObservable<URI | undefined>;
}

export interface ISessionHost extends ISessionBinding {
	readonly kind: 'grid' | 'editor';
}

export const enum SessionGridPaneKind {
	Slot = 'slot',
	Detached = 'detached',
}

export interface ISessionGridPane extends ISessionBinding {
	readonly kind: SessionGridPaneKind;
	readonly sticky: IObservable<boolean>;
	readonly tabs: IObservable<readonly IChat[]>;
}

/** A pane keeps its identity while its session, selected chat or draft changes. */
class SessionBinding implements ISessionBinding {
	readonly id = generateUuid();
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
	readonly kind = 'editor';
}

export class SessionGridPane extends SessionBinding implements ISessionGridPane {
	readonly sticky = observableValue(this, false);
	readonly tabs = derived(reader => {
		if (this.kind === SessionGridPaneKind.Detached) {
			const chat = this.chat.read(reader);
			return chat ? [chat] : [];
		}
		return this.session.read(reader)?.chats.read(reader) ?? [];
	});

	constructor(readonly kind: SessionGridPaneKind, draft: (id: string) => ISession | undefined) { super(draft); }
}

/** Commands bound to the window follow the selected pane without rebinding their host. */
export class SessionGridHost implements ISessionHost {
	readonly id = generateUuid();
	readonly kind = 'grid';
	readonly selection;
	readonly session;
	readonly chat;
	readonly chatResource;

	constructor(activePane: IObservable<ISessionGridPane | undefined>) {
		this.selection = derived(reader => activePane.read(reader)?.selection.read(reader));
		this.session = derived(reader => activePane.read(reader)?.session.read(reader));
		this.chat = derived(reader => activePane.read(reader)?.chat.read(reader));
		this.chatResource = this.chat.map(chat => chat?.resource);
	}
}
