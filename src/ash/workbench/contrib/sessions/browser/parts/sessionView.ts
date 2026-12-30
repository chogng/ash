import type { ChatVersionPane } from '../sessionsService.js';
import './media/sessionView.css';
import { createServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import { Event } from '../../../../../base/common/event.js';
import type { SessionsViewSelection } from '../../../../services/sessions/browser/visibleSessions.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { ScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import type { IView } from '../../../../../base/browser/ui/grid/grid.js';
import { Disposable, DisposableMap, type IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableValue } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { toCssContentWidth } from '../../../chat/common/widget/chatLayoutService.js';
import type { ISessionChatView } from '../chat/chatView.js';
import type { IActiveSessionThread, ISessionComposerState } from '../../../../services/sessions/common/session.js';
import type { SessionsConversationKind } from '../../../../services/sessions/common/sessionsConversation.js';
import type { ChatContentWidthController } from './chatContentWidth.js';

export interface ISessionsConversationPane extends ISessionChatView {
	didHistoryFail?(): Promise<boolean>;
	focusDraftPicker?(picker: 'workspace' | 'environment'): void;
	readonly infoVisible?: boolean;
	toggleInfo?(): void;
	readonly model: {
		selectThread(active: IActiveSessionThread): Promise<void>;
		selectUntitledSession(session: ISessionComposerState): void;
	};
}

// Contributed conversations may own a composer that cannot transfer a native Chat draft.
export type ISessionPane = IDisposable & Pick<ISessionChatView, 'element' | 'setVisible' | 'focus' | 'setSplit' | 'addContext' | 'appendToDraft' | 'startVoiceConversation'>
	& Partial<Pick<ISessionChatView, 'input'>>;

export interface ISessionPaneFactory {
	readonly _serviceBrand: undefined;
	readonly onDidUnregisterSource: Event<string>;
	createChatView(sourceId: string, container: HTMLElement, pane?: ChatVersionPane): ISessionPane;
	createSessionChatView(container: HTMLElement, options: {
		readonly panelId: string;
		readonly selection: SessionsViewSelection;
		readonly createNewSession: () => void;
		readonly onDidChangeInfo: () => void;
	}): ISessionsConversationPane;
}

export const ISessionPaneFactory = createServiceIdentifier<ISessionPaneFactory>('sessionsChatViewFactory');

interface ISessionViewOptions<TSelection, TChat extends ISessionPane> {
	readonly selection: TSelection;
	readonly kind: SessionsConversationKind;
	readonly contentWidth: Pick<ChatContentWidthController, 'maxContentWidth' | 'widthPreview'>;
	readonly createPane: (kind: SessionsConversationKind, container: HTMLElement, panelId: string, selection: TSelection) => TChat;
	readonly bindPane?: (pane: TChat, selection: TSelection) => void;
	readonly shouldRecreatePane?: (previous: TSelection, next: TSelection) => boolean;
	readonly activateSelection?: (selection: TSelection) => void;
	readonly closeSelection?: (selection: TSelection) => void;
}

let nextChatPaneId = 0;

/** One Session's retained chat surface, shared by the Chat and Code compositions. */
export class SessionView<TSelection, TChat extends ISessionPane> extends Disposable implements IView {
	readonly onDidChange = Event.None;
	readonly element: HTMLElement;
	readonly minimumWidth = 300;
	readonly maximumWidth = Number.POSITIVE_INFINITY;
	readonly minimumHeight = 240;
	readonly maximumHeight = Number.POSITIVE_INFINITY;
	private readonly split = observableValue(this, false);
	private readonly widthBinding = this._register(new MutableDisposable());
	private readonly panes = this._register(new DisposableMap<SessionsConversationKind, TChat>());
	private readonly closeAction: HTMLElement;
	private readonly paneContainer: HTMLElement;
	private selection: TSelection;
	private kind: SessionsConversationKind;
	private visible = true;

	constructor(container: HTMLElement, private readonly options: ISessionViewOptions<TSelection, TChat>) {
		super();
		this.selection = options.selection;
		this.kind = options.kind;
		this.element = h(container.ownerDocument, 'article');
		this.element.className = 'ash-sessions-chat-slot';
		// Only the chat widget fills a split. Its siblings keep the centered column.
		this._register(autorun(reader => {
			this.element.style.setProperty('--ash-session-centered-content-max-width', toCssContentWidth(options.contentWidth.maxContentWidth.read(reader)));
		}));
		const scroll = this._register(new ScrollableElement(this.element, { direction: 'vertical', tabIndex: -1 }));
		this.paneContainer = scroll.contentElement;
		this.paneContainer.classList.add('ash-session-pane');
		this._register(toDisposable(() => this.element.remove()));
		try {
			this.attachPane(this.getOrCreatePane(this.kind));
		} catch (error) {
			this.dispose();
			throw error;
		}
		this.closeAction = h(container.ownerDocument, 'div', { className: 'ash-sessions-chat-slot-close' });
		this.closeAction.hidden = true;
		this.element.append(this.closeAction);
		const closeLabel = localize('sessions.closeSession', 'Close Session');
		this._register(new Button(this.closeAction, {
			...defaultButtonStyles,
			presentation: 'secondary',
			icon: Lxicon.closeLarge,
			iconOnly: true,
			label: closeLabel,
			title: closeLabel,
			onClick: () => options.closeSelection?.(this.selection),
		}));
		const activate = () => {
			if (!this.element.classList.contains('active')) options.activateSelection?.(this.selection);
		};
		this._register(addDisposableListener(this.element, 'focusin', activate));
		this._register(addDisposableListener(this.element, 'pointerdown', activate));
	}

	get currentSelection(): TSelection { return this.selection; }

	get activeChat(): TChat { return this.panes.get(this.kind)!; }

	openSession(selection: TSelection): void {
		const { shouldRecreatePane } = this.options;
		const previous = this.selection;
		this.selection = selection;
		if (shouldRecreatePane?.(previous, selection)) {
			const focused = this.element.contains(this.element.ownerDocument.activeElement);
			// The host owns the pane's services. Rebind them while retaining the draft identity.
			this.panes.clearAndDisposeAll();
			const pane = this.getOrCreatePane(this.kind);
			this.attachPane(pane);
			if (focused && this.visible) pane.focus();
			return;
		}
		for (const [, pane] of this.panes) this.options.bindPane?.(pane, this.selection);
	}

	setConversationKind(kind: SessionsConversationKind): void {
		if (kind === this.kind || this.isDisposed) return;
		const previous = this.activeChat;
		const next = this.getOrCreatePane(kind);
		const focused = this.element.contains(this.element.ownerDocument.activeElement);
		if (next.input) previous.input?.moveDraftTo(next.input);
		previous.setVisible(false);
		previous.element.remove();
		this.kind = kind;
		this.attachPane(next);
		if (focused && this.visible) next.focus();
	}

	setSplit(split: boolean): void {
		this.closeAction.hidden = !split;
		this.split.set(split, undefined);
	}

	focus(): void { this.activeChat.focus(); }
	layout(_width: number, _height: number): void { }

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.activeChat.setVisible(visible);
	}

	private getOrCreatePane(kind: SessionsConversationKind): TChat {
		let pane = this.panes.get(kind);
		if (!pane) {
			pane = this.options.createPane(kind, this.paneContainer, `ash-sessions-conversation-pane-${++nextChatPaneId}`, this.selection);
			pane.element.setAttribute('role', 'region');
			pane.setVisible(false);
			pane.element.remove();
			this.panes.set(kind, pane);
			this.options.bindPane?.(pane, this.selection);
		}
		return pane;
	}

	private attachPane(pane: TChat): void {
		this.element.dataset.conversationKind = this.kind;
		this.widthBinding.value = autorun(reader => {
			pane.setSplit(this.split.read(reader), this.options.contentWidth.widthPreview.read(reader));
		});
		this.paneContainer.append(pane.element);
		pane.setVisible(this.visible);
	}

}
