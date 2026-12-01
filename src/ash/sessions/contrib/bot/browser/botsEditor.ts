import { addDisposableListener, getWindow, h, type IDimension } from '../../../../base/browser/dom.js';
import { isAncestorOfActiveElement } from '../../../../base/browser/focus.js';
import { CancellationTokenSource, throwIfCancelled, type CancellationToken } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableFromEvent, observableValue, type IObservable, type IReader } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsService } from '../../../services/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import { NewChatView } from '../../chat/browser/chatView.js';
import { renderBotAvatar } from './botAvatar.js';
import type { IBotItemAction } from './botActions.js';
import { botDraftId, botsTitle, type IBotBehavior, type IBotEntry, type IBotHost } from './botRegistry.js';
import { bindBotAccessibility } from './botsAccessibility.js';
import { IBotsViewState, type BotsViewState, userBotId } from './botsViewState.js';
import { RoleBot } from './roleBot.js';

const botUserName = localize('sessions.bots.you', 'You');

export class BotsEditor extends EditorPane {
	static readonly ID = 'sessions.editor.bots';
	readonly id = BotsEditor.ID;
	private readonly activation = this._register(new MutableDisposable<DisposableStore>());
	private readonly chat = this._register(new MutableDisposable<NewChatView>());
	private readonly pendingAction = this._register(new MutableDisposable());
	private readonly visible = observableValue(this, false);
	private readonly displayed = observableValue<IActiveSessionThread | undefined>(this, undefined);
	private behavior: IBotBehavior | undefined;
	private dimension: IDimension | undefined;
	private root!: HTMLElement;

	constructor(
		@IBotsViewState private readonly bots: BotsViewState,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionsService private readonly sessionViews: ISessionsService,
		@INotificationService private readonly notifications: INotificationService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@IAccessibleViewService private readonly accessibleViews: IAccessibleViewService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) { super(BotsEditor.ID, theme, storage); }

	public override create(parent: HTMLElement): void {
		const document = parent.ownerDocument;
		this.root = h(document, 'section', {
			className: 'ash-bots-page', properties: { tabIndex: -1 }, attributes: { 'aria-label': botsTitle.value },
		});
		parent.append(this.root);
		super.create(this.root);
		this._register(toDisposable(() => this.root.remove()));
		bindBotAccessibility(this.root, this._store, this.contexts, this.accessibleViews, this.configuration);
		let mounted: string | undefined;
		this._register(autorun(reader => {
			const id = this.bots.activeBot.read(reader);
			const entry = this.bots.entries.read(reader).find(bot => bot.id === id);
			if (entry?.id === mounted) return;
			mounted = entry?.id;
			this.activation.clear();
			this.pendingAction.clear();
			this.chat.value?.setVisible(false);
			this.chat.clear();
			this.behavior = undefined;
			this.displayed.set(undefined, undefined);
			this.root.replaceChildren();
			this.root.setAttribute('aria-label', entry?.title ?? botsTitle.value);
			if (entry) this.mount(entry);
		}));
		const markViewed = () => this.markThreadViewed();
		this._register(this.onDidFocus(markViewed));
		this._register(addDisposableListener(getWindow(document), 'focus', markViewed));
		this._register(addDisposableListener(document, 'visibilitychange', markViewed));
		this._register(autorun(reader => this.markThreadViewed(reader)));
	}

	private mount(entry: IBotEntry): void {
		const lifetime = this.activation.value = new DisposableStore();
		const document = this.root.ownerDocument;
		const face = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
		const description = h(document, 'p');
		const welcome = h(document, 'div', { className: 'ash-bots-welcome' }, face, description);
		const conversation = h(document, 'section', { className: 'ash-bots-conversation ash-chat-content-layout' }, welcome);
		const body = h(document, 'div', { className: 'ash-bots-body' }, conversation);
		this.root.append(body);
		const host: IBotHost = {
			id: entry.id, body, conversation, navigation: entry.navigation, visible: this.visible,
			getChat: () => this.chat.value, runAction: (action, submission) => this.runAction(entry.id, action, submission)
		};
		const behavior: IBotBehavior = this.behavior = lifetime.add(entry.behavior
			? this.instantiation.createInstance(entry.behavior, host) : this.instantiation.createInstance(RoleBot, host, entry));
		const portrait = derived(reader => this.bots.readAvatar(entry.id, reader) ?? entry.avatar);
		const avatar = (element: HTMLElement) => autorun(reader => renderBotAvatar(element, portrait.read(reader), entry.icon));
		lifetime.add(avatar(face));

		const assistantName = observableValue(this, entry.title);
		const assistantAvatar = (element: HTMLElement) => autorun(reader => {
			const portrait = entry.id === 'user' ? this.bots.readAvatar(userBotId(assistantName.read(reader)), reader) : undefined;
			renderBotAvatar(element, portrait, Lxicon.bot);
		});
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
			const state = behavior.readState(reader);
			welcomeText = state.welcome ?? this.bots.entries.read(reader).find(bot => bot.id === entry.id)?.description ?? entry.description;

			const options = state.conversation;
			assistantName.set(options.assistantName ?? entry.title);
			const selection = options.selection;
			const active = selection.kind === 'session' ? selection.active : undefined;
			const key = selection.kind === 'session' ? JSON.stringify([selection.active.session.sessionId, selection.active.threadId]) : selection.session.untitledSessionId;
			const label = options.label ?? entry.navigation?.selection.read(reader)?.label ?? options.assistantName;
			if (label && label !== entry.title) {
				conversation.setAttribute('aria-label', label);
			} else {
				conversation.removeAttribute('aria-label');
			}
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
			behavior.clearDetail?.();
			submittingDraft = undefined;
			const canInsertPrompt = () => this.chat.value === view && this.isVisible()
				&& !this.pendingAction.value && !this.configuration.getValue<boolean>(ChatAIDisabledSettingId);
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
					additionalActions: [...(options.input?.additionalActions ?? []), ...promptActions],
				},
				messagePresentation: {
					user: { name: botUserName, icon: Lxicon.account },
					assistant: { get name() { return assistantName.get(); }, renderAvatar: entry.collection ? assistantAvatar : avatar },
					getReferences: options.getReferences,
				},
			});
			const events = chatEvents.value = new DisposableStore();
			events.add(view.model.onDidChange(updateWelcome));
			if (selection.kind === 'untitled') {
				submittingDraft = observableFromEvent('Bot draft submission', view.model.onDidChange,
					() => view.model.selectedSession.kind === 'untitled' && view.model.state === 'submitting');
				submittingDraft.read(reader);
			}
			view.setVisible(this.isVisible());
			updateWelcome();
		}));
		if (this.dimension) behavior.layout?.(this.dimension);
	}

	public async runItemAction(botId: string, action: IBotItemAction, restoreFocus: () => void): Promise<void> {
		const bot = this.bots.entries.get().find(entry => entry.id === botId);
		if (!bot || !action.appliesTo(bot)) return;
		const openBot = () => {
			this.bots.activeBot.set(bot.id, undefined);
			this.focus();
		};
		// Navigation cancels outstanding work on the displayed page. The command still addresses the originating row.
		await this.runAction(this.bots.activeBot.get(), async (pageCurrent, token) => {
			const isCurrent = () => pageCurrent() && this.bots.entries.get().some(entry => entry.id === bot.id);
			await this.instantiation.invokeFunction(services => {
				if (isCurrent() && (action.enabled?.(services) ?? true)) {
					return action.run(services, { bot, parent: this.root, isCurrent, token, restoreFocus, openBot });
				}
			});
		}, undefined, action.requiresAI);
	}

	private async runAction<T>(bot: string, action: (isCurrent: () => boolean, token: CancellationToken) => Promise<T>,
		submission?: { readonly signal?: AbortSignal; }, requiresAI = true): Promise<T | undefined> {
		if (submission?.signal?.aborted || !this.isVisible() || this.pendingAction.value || this.bots.activeBot.get() !== bot || requiresAI && this.configuration.getValue<boolean>(ChatAIDisabledSettingId)) return undefined;
		const source = new CancellationTokenSource();
		using cancellation = submission?.signal && addDisposableListener(submission.signal, 'abort', () => source.cancel());
		const navigationRevision = this.sessionViews.navigationRevision;
		const selectionRevision = this.sessions.navigationRevision;
		const lifetime = this.pendingAction.value = toDisposable(() => source.dispose(true));
		const isCurrent = () => !source.token.isCancellationRequested && this.pendingAction.value === lifetime && this.isVisible() && this.bots.activeBot.get() === bot
			&& navigationRevision === this.sessionViews.navigationRevision && selectionRevision === this.sessions.navigationRevision
			&& (!requiresAI || !this.configuration.getValue<boolean>(ChatAIDisabledSettingId));
		try {
			return await action(isCurrent, source.token);
		} catch (error) {
			if (submission) throw error;
			if (isCurrent() && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
			return undefined;
		} finally {
			if (this.pendingAction.value === lifetime) this.pendingAction.clear();
		}
	}

	private markThreadViewed(reader?: IReader): void {
		const entry = this.displayed.read(reader);
		if (!entry || !this.visible.read(reader)) return;
		const document = this.root.ownerDocument;
		if (!document.hidden && document.hasFocus() && isAncestorOfActiveElement(this.root)) {
			this.sessionViews.markVisibleThreadViewed({ sessionId: entry.session.sessionId, threadId: entry.threadId });
		}
	}

	public getAccessibleContent(focused: Element | null): string {
		const detail = this.behavior?.getAccessibleDetail?.(focused);
		if (detail !== undefined) {
			return detail;
		}
		const entry = this.bots.entries.get().find(bot => bot.id === this.bots.activeBot.get());
		const transcript = this.chat.value?.model.items.map(item => {
			const speaker = item.type === 'userMessage' ? botUserName : item.type === 'agentMessage' ? entry?.title : item.label;
			return speaker ? speaker + '\n' + item.text : item.text;
		}).join('\n\n');
		return transcript || this.root.innerText;
	}

	public override async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> { throwIfCancelled(signal); }
	public override clearInput(): void { this.behavior?.clearDetail?.(); }
	public override layout(dimension: IDimension): void {
		this.dimension = dimension;
		this.behavior?.layout?.(dimension);
	}
	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.visible.set(visible, undefined);
		if (!visible) this.pendingAction.clear();
		this.chat.value?.setVisible(visible);
		if (visible) {
			void this.bots.refreshUserBots().catch(error => { if (this.isVisible() && !isCancellationError(error)) this.notifications.error(toErrorMessage(error)); });
			this.markThreadViewed();
		}
	}
	public override focus(): void {
		if (this.chat.value) this.chat.value.focus();
		else this.root.focus();
	}
}
