import { canceled } from '../../../../../base/common/errors.js';
import { toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { derived, observableValue, type IObservable } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { createServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import type { IView } from '../../../../common/views.js';
import type { ChatContextAttachment, ChatDraftMedia } from '../../../../services/chat/common/chatContextService.js';
import type { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import type { ISessionBinding } from '../../../../services/sessions/browser/sessionHost.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { CHAT_VIEW_ID } from '../../../chat/common/chat.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';

/** A mounted view lends its selection and composer for the lifetime of its registration. */
export interface IEditorWindowSessionsPresenter extends Pick<IView, 'id' | 'focus'> {
	readonly selectedChatBinding: IObservable<ISessionBinding | undefined>;
	captureActiveDraft(): ReturnType<IChatSessionNavigationService['captureActiveDraft']>;
	appendToDraft(text: string, media?: ChatDraftMedia): void;
	addContext(context: ChatContextAttachment): void;
	startVoiceConversation(): Promise<void>;
}

export const IEditorWindowSessionsPresenterService = createServiceIdentifier<IEditorWindowSessionsPresenterService>('editorWindowSessionsPresenterService');

type ComposerOptions = Parameters<IChatSessionNavigationService['createNewConversation']>[0];

export interface IEditorWindowSessionsPresenterService {
	readonly _serviceBrand: undefined;
	/** The latest live registration wins, even when the same view registers twice. */
	readonly presenter: IObservable<IEditorWindowSessionsPresenter | undefined>;
	registerPresenter(presenter: IEditorWindowSessionsPresenter): IDisposable;
	openChat(sessionId: string, threadId: string): Promise<void>;
	focusChat(sessionId: string, threadId: string): Promise<void>;
	openComposer(options?: ComposerOptions): Promise<boolean>;
	captureActiveDraft(): ReturnType<IChatSessionNavigationService['captureActiveDraft']>;
	appendToActiveDraft(text: string, media?: ChatDraftMedia, context?: ChatContextAttachment): Promise<void>;
	startVoiceConversation(): Promise<void>;
}

/** Selection can precede view creation. Only explicit reveal requests may create a view. */
export class EditorWindowSessionsPresenterService implements IEditorWindowSessionsPresenterService {
	declare readonly _serviceBrand: undefined;
	private readonly registrations = observableValue<readonly { presenter: IEditorWindowSessionsPresenter; }[]>(this, []);
	readonly presenter = derived(reader => this.registrations.read(reader).at(-1)?.presenter);

	constructor(
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@IViewsService private readonly views: IViewsService,
	) { }

	registerPresenter(presenter: IEditorWindowSessionsPresenter): IDisposable {
		const entry = { presenter };
		this.registrations.set([...this.registrations.get(), entry], undefined);
		return toDisposable(() => this.registrations.set(this.registrations.get().filter(candidate => candidate !== entry), undefined));
	}

	private get viewId(): string {
		return this.presenter.get()?.id ?? CHAT_VIEW_ID;
	}

	async openChat(sessionId: string, threadId: string): Promise<void> {
		await this.sessions.openThread(sessionId, threadId);
		await this.focusChat(sessionId, threadId);
	}

	async focusChat(sessionId: string, threadId: string): Promise<void> {
		// A later selection can supersede a slow open before it reaches the window.
		const active = this.sessions.activeUntitledSession ? undefined : this.sessions.active;
		if (active?.session.sessionId === sessionId && active.threadId === threadId) await this.views.focusView(this.viewId);
	}

	async openComposer(options?: ComposerOptions): Promise<boolean> {
		const draft = this.sessions.createNewSession(undefined, undefined, options?.providerId);
		if (options?.agent) this.sessions.setUntitledSessionAgent(draft.sessionId, options.agent);
		return options?.focus === false ? true : this.views.focusView(this.viewId);
	}

	async captureActiveDraft(): ReturnType<IChatSessionNavigationService['captureActiveDraft']> {
		return this.presenter.get()?.captureActiveDraft();
	}

	private async revealPresenter(): Promise<IEditorWindowSessionsPresenter | undefined> {
		const target = this.presenter.get();
		const view = await this.views.openView<IView & IEditorWindowSessionsPresenter>(target?.id ?? CHAT_VIEW_ID);
		if (!view) return undefined;
		// A replacement view can have the same ID. Never deliver a draft or voice request to its replacement.
		const current = this.presenter.get();
		if (current !== view || (target && current !== target)) throw canceled();
		return current;
	}

	async appendToActiveDraft(text: string, media?: ChatDraftMedia, context?: ChatContextAttachment): Promise<void> {
		const view = await this.revealPresenter();
		if (!view) throw new Error('Chat view is unavailable for a configuration draft');
		view.appendToDraft(text, media);
		if (context) view.addContext(context);
		view.focus();
	}

	async startVoiceConversation(): Promise<void> {
		const view = await this.revealPresenter();
		if (!view) throw new Error(localize('agentsVoice.viewUnavailable', 'Chat view is unavailable for voice'));
		await view.startVoiceConversation();
	}
}
