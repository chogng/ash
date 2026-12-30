import { h } from '../../../../../base/browser/dom.js';
import { Disposable, toDisposable, type DisposableStore, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../../base/common/observable.js';
import type { IOpenAgentsWindowOptions } from '../../../../../platform/native/common/nativeHost.js';
import type { ChatContextAttachment, ChatDraftMedia } from '../../../../services/chat/common/chatContextService.js';
import type { SessionId } from '../../../../services/sessions/common/session.js';
import type { ChatWidget } from '../../../chat/browser/widget/chatWidget.js';
import type { IChatInputPart } from '../../../chat/browser/widget/input/chatInputPart.js';
import './media/chatView.css';

export interface ISessionChatView extends IDisposable {
	readonly element: HTMLElement;
	readonly sessionId: SessionId | undefined;
	readonly input: Pick<IChatInputPart, 'moveDraftTo' | 'replaceDraft'>;
	focus(): void;
	startVoiceConversation(): Promise<void>;
	acquireContext(prepare: (signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>): Promise<readonly ChatContextAttachment[]>;
	addContext(attachment: ChatContextAttachment): void;
	appendToDraft(text: string, media?: ChatDraftMedia): void;
	captureDraft(): Promise<{ readonly draft: NonNullable<IOpenAgentsWindowOptions['draft']>; clear(): void; } | undefined>;
	restoreDraft(draft: NonNullable<IOpenAgentsWindowOptions['draft']>): void;
	setSplit(split: boolean, previewWidth?: number): void;
	setVisible(visible: boolean): void;
}

interface IChatViewOptions {
	readonly className?: string;
	readonly label?: string;
}

/** Hosts the shared transcript and composer for a SessionView. */
export class ChatView<TWidget extends ChatWidget = ChatWidget> extends Disposable implements ISessionChatView {
	readonly element: HTMLElement;
	protected readonly widget: TWidget;
	private readonly shown = observableValue(this, false);
	protected get visible(): boolean { return this.shown.get(); }

	constructor(
		container: HTMLElement,
		createWidget: (element: HTMLElement, owner: DisposableStore, visible: IObservable<boolean>) => TWidget,
		options?: IChatViewOptions,
	) {
		super();
		this.element = h(container.ownerDocument, 'section', {
			className: options?.className ? `ash-sessions-chat-content ${options.className}` : 'ash-sessions-chat-content',
			attributes: options?.label ? { 'aria-label': options.label } : {},
		});
		container.append(this.element);
		this._register(toDisposable(() => this.element.remove()));
		try {
			this.widget = this._register(createWidget(this.element, this._store, this.shown));
			// The Session host labels the surrounding region. Its widget has no associated tab.
			this.widget.element.removeAttribute('role');
			this.widget.setVisible(false);
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	get model(): TWidget['model'] { return this.widget.model; }
	get input(): ISessionChatView['input'] { return this.widget.input; }
	get sessionId(): ISessionChatView['sessionId'] { return this.widget.sessionId; }
	setSplit(split: boolean, previewWidth?: number): void { this.widget.setMaximumWidth(split ? Number.POSITIVE_INFINITY : previewWidth); }
	focus(): void { this.widget.focus(); }
	startVoiceConversation(): Promise<void> { return this.widget.startVoiceConversation(); }
	addContext(...args: Parameters<ISessionChatView['addContext']>): void { this.widget.addContext(...args); }
	acquireContext(...args: Parameters<ISessionChatView['acquireContext']>): ReturnType<ISessionChatView['acquireContext']> { return this.widget.acquireContext(...args); }
	appendToDraft(...args: Parameters<ISessionChatView['appendToDraft']>): void { this.widget.appendToDraft(...args); }
	captureDraft(): ReturnType<ISessionChatView['captureDraft']> { return this.widget.captureDraft(); }
	restoreDraft(...args: Parameters<ISessionChatView['restoreDraft']>): void { this.widget.restoreDraft(...args); }
	setVisible(visible: boolean): void {
		this.widget.setVisible(visible);
		this.shown.set(visible, undefined);
	}
}
