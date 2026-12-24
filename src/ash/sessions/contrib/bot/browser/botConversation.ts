import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { isAncestorOfActiveElement } from '../../../../base/browser/focus.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableFromEvent, observableValue, type IObservable, type IReader } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ISessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import type { ISessionPane } from '../../../../workbench/contrib/sessions/browser/parts/sessionView.js';
import { NewChatView } from '../../../../workbench/contrib/sessions/browser/chat/newChatView.js';
import { botDraftId, discussionsTitle, type IBotEntry, type IBotHost } from './bot.js';
import { BotActionRunner } from './botActionRunner.js';
import { renderBotAvatar } from './botAvatar.js';
import { bindBotAccessibility } from './botsAccessibility.js';
import { IBotsViewState, type BotsViewState, roleConversationKey } from './botsViewState.js';
import { DiscussionView } from './discussionView.js';
import { IDiscussions, discussionPrefix, type Discussions } from './discussions.js';
import { RoleConversation } from './roleConversation.js';

const botUserName = localize('sessions.bots.you', 'You');

export class BotConversation extends Disposable implements ISessionPane {
	private readonly activation = this._register(new MutableDisposable<DisposableStore>());
	private readonly chat = this._register(new MutableDisposable<NewChatView>());
	private readonly actions;
	private readonly visible = observableValue(this, false);
	private readonly displayed = observableValue<IActiveSessionThread | undefined>(this, undefined);

	readonly element: HTMLElement;
	private discussion?: DiscussionView;

	constructor(
		parent: HTMLElement,
		@IDiscussions private readonly discussions: Discussions,
		@IBotsViewState private readonly bots: BotsViewState,
		@ISessionsListModelService private readonly list: ISessionsListModelService,
		@ISessionsService private readonly sessionViews: ISessionsService,
		@INotificationService private readonly notifications: INotificationService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@IAccessibleViewService private readonly accessibleViews: IAccessibleViewService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		this.actions = this._register(this.instantiation.createInstance(BotActionRunner, this.visible));
		const document = parent.ownerDocument;
		this.element = h(document, 'section', {
			className: 'ash-sessions-chat-content ash-bots-page', properties: { tabIndex: -1 }, attributes: { 'aria-label': discussionsTitle.value },
		});
		parent.append(this.element);
		this._register(toDisposable(() => this.element.remove()));
		bindBotAccessibility(this.element, this._store, this.contexts, this.accessibleViews, this.configuration);
		let mounted: string | undefined;
		this._register(autorun(reader => {
			const id = this.bots.activeBot.read(reader);
			const entry = this.bots.entries.read(reader).find(bot => bot.id === id);
			const identity = id.startsWith(discussionPrefix) ? id : entry && roleConversationKey(entry);
			if (identity === mounted) return;
			mounted = identity;
			this.activation.clear();
			this.actions.cancel();
			this.chat.value?.setVisible(false);
			this.chat.clear();

			this.displayed.set(undefined, undefined);
			this.element.replaceChildren();
			this.element.setAttribute('aria-label', entry?.title ?? discussionsTitle.value);
			this.discussion = undefined;
			if (id.startsWith(discussionPrefix)) {
				const lifetime = this.activation.value = new DisposableStore();
				this.discussion = lifetime.add(this.instantiation.createInstance(DiscussionView, this.element, id, this.visible));
			} else if (entry) this.mount(entry);
		}));
		const markViewed = () => this.markThreadViewed();
		this._register(addDisposableListener(this.element, 'focusin', markViewed));
		this._register(addDisposableListener(getWindow(document), 'focus', markViewed));
		this._register(addDisposableListener(document, 'visibilitychange', markViewed));
		this._register(autorun(reader => this.markThreadViewed(reader)));
	}

	private mount(entry: IBotEntry): void {
		const lifetime = this.activation.value = new DisposableStore();
		const document = this.element.ownerDocument;
		const face = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
		const description = h(document, 'p');
		const welcome = h(document, 'div', { className: 'ash-bots-welcome' }, face, description);
		const conversation = h(document, 'section', { className: 'ash-bots-conversation ash-chat-content-layout' }, welcome);
		const title = localize('sessions.discussions.expand', 'Start a discussion with {0}', entry.title);
		const actions = h(document, 'header', { className: 'ash-discussion-header' },
			h(document, 'div', { className: 'ash-discussion-title' }, h(document, 'strong', {}, entry.title)));
		this.element.append(actions, conversation);
		const pin = lifetime.add(new Button(actions, {
			...defaultButtonStyles, presentation: 'quiet', iconOnly: true, icon: Lxicon.pin, label: localize('sessions.discussions.pin', 'Pin'),
			onClick: () => {
				const session = this.displayed.get()?.session;
				if (!session) this.discussions.update(entry.id, { pinned: !this.discussions.isPinned(entry.id) });
				else if (this.list.isSessionPinned(session)) this.list.unpinSession(session);
				else this.list.pinSession(session);
			},
		}));
		const renderPin = () => {
			const session = this.displayed.get()?.session;
			const pinned = session ? this.list.isSessionPinned(session) : this.discussions.isPinned(entry.id);
			pin.icon = pinned ? Lxicon.pinFilled : Lxicon.pin;
			pin.label = pinned ? localize('sessions.discussions.unpin', 'Unpin') : localize('sessions.discussions.pin', 'Pin');
			pin.setTitle(pin.label);
		};
		lifetime.add(autorun(reader => {
			const session = this.displayed.read(reader)?.session;
			if (session && this.discussions.isPinned(entry.id)) {
				this.list.pinSession(session);
				this.discussions.update(entry.id, { pinned: false });
			}
			renderPin();
		}));
		lifetime.add(this.list.onDidChange(renderPin));
		lifetime.add(this.discussions.onDidChange(renderPin));
		lifetime.add(new Button(actions, {
			...defaultButtonStyles, presentation: 'quiet', icon: Lxicon.collab, iconOnly: true, title, label: title,
			onClick: () => { void this.discussions.chooseParticipants(undefined, entry).catch(error => this.notifications.error(toErrorMessage(error))); },
		}));
		const host: IBotHost = {
			id: entry.id,
			getChat: () => this.chat.value, runAction: (action, submission) => this.actions.run(entry.id, action, submission)
		};
		const role = lifetime.add(this.instantiation.createInstance(RoleConversation, host, entry));
		const portrait = derived(reader => this.bots.readAvatar(entry.id, reader) ?? entry.avatar);
		const avatar = (element: HTMLElement) => autorun(reader => renderBotAvatar(element, portrait.read(reader), entry.icon));
		lifetime.add(avatar(face));

		let chatKey: string | undefined;
		let submittingDraft: IObservable<boolean> | undefined;
		const chatEvents = lifetime.add(new MutableDisposable<DisposableStore>());
		let welcomeText = entry.description;
		const updateWelcome = () => {
			const view = this.chat.value;
			welcome.hidden = !!view && (view.hasConversation || view.model.state === 'loading' && !!view.model.threadId);
			description.textContent = welcome.hidden ? '' : welcomeText;
			welcome.classList.toggle('with-chat', !!view);
		};
		lifetime.add(autorun(reader => {
			const options = role.readConversation(reader);
			welcomeText = this.bots.entries.read(reader).find(bot => bot.id === entry.id)?.description ?? entry.description;

			const selection = options.selection;
			const active = selection.kind === 'session' ? selection.active : undefined;
			const key = selection.kind === 'session' ? JSON.stringify([selection.active.session.sessionId, selection.active.threadId]) : selection.session.untitledSessionId;
			if (key === chatKey) { updateWelcome(); return; }
			const model = this.chat.value?.model;
			// The catalog may publish a first request before its composer has bound the durable thread.
			if (active && submittingDraft?.read(reader)) return;
			chatKey = key;
			this.displayed.set(active, undefined);
			if (active && model?.threadId === active.threadId && model.sessionId === active.session.sessionId) { updateWelcome(); return; }
			this.chat.value?.setVisible(false);
			chatEvents.clear();
			this.chat.clear();
			submittingDraft = undefined;
			const canInsertPrompt = () => this.chat.value === view && this.visible.get()
				&& !this.actions.busy && !this.configuration.getValue<boolean>(ChatAIDisabledSettingId);
			const promptActions = (entry.prompts ?? []).map((prompt, index) => ({
				id: 'bot.prompt.' + index, label: prompt.label, tooltip: prompt.text,
				get enabled() { return canInsertPrompt(); },
				run: () => {
					if (!canInsertPrompt()) return;
					view.appendToDraft(prompt.text);
					view.focus();
				},
			}));
			const view: NewChatView = this.chat.value = this.instantiation.createInstance(NewChatView, conversation, {
				...options, panelId: 'ash-bots-chat', onDidChangeInfo: () => { },
				input: {
					...options.input, initialUntitledId: active && botDraftId(entry.id),
					layout: 'compact-without-footer',
					additionalActions: [...(options.input?.additionalActions ?? []), ...promptActions],
				},
				messagePresentation: {
					user: { name: botUserName, icon: Lxicon.account },
					assistant: { name: entry.title, renderAvatar: avatar },
				},
			});
			const events = chatEvents.value = new DisposableStore();
			events.add(view.model.onDidChange(updateWelcome));
			if (selection.kind === 'untitled') {
				submittingDraft = observableFromEvent('Bot draft submission', view.model.onDidChange,
					() => view.model.selectedSession.kind === 'untitled' && view.model.state === 'submitting');
				submittingDraft.read(reader);
			}
			view.setVisible(this.visible.get());
			updateWelcome();
		}));
	}

	private markThreadViewed(reader?: IReader): void {
		const entry = this.displayed.read(reader);
		if (!entry || !this.visible.read(reader)) return;
		const document = this.element.ownerDocument;
		if (!document.hidden && document.hasFocus() && isAncestorOfActiveElement(this.element)) {
			this.sessionViews.markVisibleThreadViewed({ sessionId: entry.session.sessionId, threadId: entry.threadId });
		}
	}

	setSplit(split: boolean, previewWidth?: number): void {
		this.chat.value?.setSplit(split, previewWidth);
	}

	addContext(...args: Parameters<ISessionPane['addContext']>): void { this.chat.value?.addContext(...args); }
	appendToDraft(text: string): void { this.chat.value?.appendToDraft(text); }
	async startVoiceConversation(): Promise<void> { await this.chat.value?.startVoiceConversation(); }

	setVisible(visible: boolean): void {
		if (visible === this.visible.get()) return;
		this.visible.set(visible, undefined);
		if (!visible) this.actions.cancel();
		this.chat.value?.setVisible(visible);
		if (visible) this.markThreadViewed();
	}

	focus(): void {
		if (this.discussion) this.discussion.focus();
		else if (this.chat.value) this.chat.value.focus();
		else this.element.focus();
	}
}
