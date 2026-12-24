import { Emitter } from '../../../../base/common/event.js';
import { canceled, isCancellationError, onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, DisposableMap, MutableDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, observableValue, type IReader } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { ModelRef } from '../../../../platform/models/common/agentModels.js';
import type { ChatInputState } from '../../../../workbench/contrib/chat/browser/widget/input/chatInput.js';
import { IChatSessionsService, type IChatSession, type IChatSessionItem, type ChatSessionMessage, type IChatSessionItemController } from '../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { ContributedChatSessionUri } from '../../../../workbench/contrib/chat/common/model/chatUri.js';
import type { IChatListItem } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import type { ChatSubmissionOptions } from '../../../../workbench/services/chat/common/chatService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { CHAT_WORKSPACE_ENTRY_REQUEST, CHAT_WORKSPACE_NAVIGATION_ID, SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { ActivityBarItemContext, AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { showChatListConversation, type ChatListSnapshot, type ChatListSource } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import { IChatViewFactory, type ICompactChatModel } from '../../../../workbench/contrib/sessions/browser/chat/chatViewFactory.js';
import { ChatArchiveActions } from './chatArchiveActions.js';

/** One catalog slot follows the live extension registrations without rebuilding other chat sources. */
export class ExtensionChatListSource extends Disposable implements ChatListSource {
	private readonly sources = this._register(new DisposableMap<IChatSessionItemController, ExtensionChatSession>());
	private readonly active = observableValue<readonly ExtensionChatSession[]>(this, []);
	readonly snapshot = derived<ChatListSnapshot>(reader => {
		const catalogs = this.active.read(reader).map(source => source.snapshot.read(reader));
		return { entries: catalogs.flatMap(catalog => catalog.entries), projects: catalogs.flatMap(catalog => catalog.projects ?? []) };
	});

	constructor(
		@IChatSessionsService registry: IChatSessionsService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this._register(autorun(reader => {
			const providers = registry.itemControllers.read(reader);
			for (const provider of this.sources.keys()) {
				if (!providers.includes(provider)) this.sources.deleteAndDispose(provider);
			}
			this.active.set(providers.map(provider => this.sources.get(provider)
				?? this.sources.set(provider, instantiation.createInstance(ExtensionChatSession, provider))), undefined);
		}));
	}
}

class ExtensionChatSession extends Disposable {
	private session?: IChatSession;
	private readonly contentListener = this._register(new MutableDisposable<IDisposable>());
	private opening?: AbortController;
	private readonly selected = observableValue<string | undefined>(this, undefined);
	private readonly draftId = observableValue(this, generateUuid());
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly composerChanged = this._register(new Emitter<void>());
	readonly onDidChangeComposer = this.composerChanged.event;
	private readonly entry: IAgentWindowEntry;
	private readonly source: string;
	private readonly archive?: ChatArchiveActions;
	private refreshTask?: AbortController;
	private readonly syncAction = this._register(new MutableDisposable<IDisposable>());
	private syncTask?: AbortController;
	private syncEnabled?: boolean;
	private get busy(): boolean { return !!this.opening || !!this.session?.isInProgress; }
	private loading = false;
	private error?: string;
	private catalogError?: string;
	private draftText = '';
	private modelId?: string;
	private projectId?: string;
	generation = 0;
	items: readonly IChatListItem[] = [];

	readonly snapshot = derived<ChatListSnapshot>(reader => {
		const catalog = this.provider.catalog.read(reader);
		const scope = this.provider.connection?.scope.read(reader) ?? catalog.sync?.scope;
		// An import can replace a conversation with another one that reuses its ID.
		const current = () => scope === (this.provider.connection?.scope.get() ?? this.provider.catalog.get().sync?.scope) && (!this.archive || this.provider.catalog.get() === catalog);
		const selected = this.window.conversationBrowserContext.read(reader)?.id === this.source ? this.selected.read(reader) : undefined;
		const key = (kind: string, id: string) => JSON.stringify([this.source, scope, kind, id]);
		return {
			entries: this.provider.items.map(item => {
				const id = ContributedChatSessionUri.sessionId(item.resource)!;
				return {
					id: key('session', id), title: item.label, selected: selected === id,
					defaultIcon: this.provider.icon, updatedAt: item.updatedAt,
					projectId: item.projectId && key('project', item.projectId),
					open: (signal, _thread, sidebar) => this.open(item, current, signal, sidebar),
				};
			}),
			projects: catalog.projects.map(project => ({
				id: key('project', project.id), title: project.title,
				history: catalog.sync?.projectNavigation && catalog.sync.projectNavigation.selected !== project.id
					? { state: 'more', manual: true, load: () => { if (current()) void this.openProject(project.id); } }
					: { state: 'complete' },
				startChat: this.provider.archive ? undefined : signal => current() ? this.start(project.id, signal) : Promise.resolve(),
			})),
		};
	});

	constructor(
		private readonly provider: IChatSessionItemController,
		@IChatSessionsService private readonly sessions: IChatSessionsService,
		@IAgentWindowService private readonly window: IAgentWindowService,
		@IChatViewFactory views: IChatViewFactory,
		@ICommandService private readonly commands: ICommandService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const source = this.source = 'extensionChat.' + provider.id;
		const restoreCommand = 'sessions.show.' + source;
		const newSessionCommand = 'sessions.new.' + source;
		this.entry = {
			id: source, chatSource: source, content: 'conversation', activityContext: 'sessions.activity.' + source,
			sidebarContainerId: CHAT_WORKSPACE_NAVIGATION_ID, restoreCommand, newSessionCommand,
		};
		this._register(views.registerSource(source, {
			id: 'sessions.editor.' + source, rootClass: 'ash-extension-chat-widget',
			title: () => provider.title, inputLabel: () => localize('sessions.extensionChat.ask', 'Ask {0}', provider.title),
			model: new SyncDescriptor(ExtensionChatModel, [this]), textOnly: true, explicitModelSelection: true,
			accessibility: {
				focusContext: 'extensionChatFocused', verbositySetting: AccessibilityVerbositySettingId.Chat,
				hint: () => localize('sessions.extensionChat.hint', 'Press Alt+F1 for chat accessibility help.'),
			},
		}));
		this._register(CommandsRegistry.register(restoreCommand, (_accessor, origin) => {
			if (!this.available) return false;
			if (origin === CHAT_WORKSPACE_ENTRY_REQUEST) return this.entry;
			return window.openEntry(this.entry, undefined, origin === 'restore' ? { source: origin } : undefined);
		}));
		if (provider.archive) {
			this.archive = this._register(instantiation.createInstance(ChatArchiveActions, { title: provider.title, icon: provider.icon, archive: provider.archive }, newSessionCommand));
		} else {
			const start = () => this.start();
			this._register(registerAction2(class NewExtensionChat extends Action2 {
				constructor() {
					super({
						id: newSessionCommand, title: localize2('sessions.extensionChat.new', 'New Chat with {0}', provider.title),
						icon: provider.icon, f1: true,
						precondition: AgentWindowModeContext.isEqualTo('chat'),
						menu: {
							id: Menus.ActivityBarContext, group: 'navigation',
							when: ContextKeyExpr.and(ActivityBarItemContext.isEqualTo('sessions.newSession'), AgentWindowModeContext.isEqualTo('chat')),
						},
					});
				}
				run() { return start(); }
			}));
		}
		this._register(provider.onDidChangeChatSessionItems(() => {
			if (this.archive) {
				this.reset();
				if (this.window.newSessionCommand === newSessionCommand) {
					void this.commands.executeCommand(SHOW_ASH_CHAT_COMMAND).catch(onUnexpectedError);
				}
			}
			void this.refresh();
		}));
		const connection = provider.connection;
		if (connection) {
			// A catalog row, model choice, transcript or draft must never outlive its account.
			let previous: string | undefined;
			this._register(autorun(reader => {
				const scope = connection.scope.read(reader);
				if (scope === previous) return;
				if (previous !== undefined) {
					this.refreshTask?.abort();
					this.modelId = undefined;
					this.catalogError = undefined;
					this.reset();
					if (this.window.newSessionCommand === newSessionCommand) {
						void this.commands.executeCommand(SHOW_ASH_CHAT_COMMAND).catch(onUnexpectedError);
					}
				}
				previous = scope;
				if (scope) void this.refresh();
			}));
		} else {
			void this.refresh();
		}
	}

	private get available(): boolean {
		return !this.isDisposed && (!this.provider.connection || !!this.provider.connection.scope.get());
	}

	private updateSyncAction(enabled: boolean): void {
		if (enabled === this.syncEnabled) return;
		this.syncEnabled = enabled;
		const toggle = () => enabled ? this.toggleSync(false) : this.start();
		const provider = this.provider;
		const id = this.entry.newSessionCommand + '.sync';
		this.syncAction.clear();
		this.syncAction.value = registerAction2(class ToggleSync extends Action2 {
			constructor() {
				super({
					id, icon: provider.icon, f1: true,
					title: enabled
						? localize2('sessions.extensionChat.stopSync', 'Stop syncing {0}', provider.title)
						: localize2('sessions.extensionChat.startSync', 'Start syncing {0}', provider.title),
					precondition: AgentWindowModeContext.isEqualTo('chat'),
					menu: {
						id: Menus.ActivityBarContext, group: 'navigation',
						when: ContextKeyExpr.and(ActivityBarItemContext.isEqualTo('sessions.newSession'), AgentWindowModeContext.isEqualTo('chat')),
					},
				});
			}
			run() { return toggle(); }
		});
	}

	private async openProject(projectId: string): Promise<void> {
		if (!this.provider.openProject || this.busy || this.syncTask || !this.available) return;
		this.refreshTask?.abort();
		const task = this.refreshTask = new AbortController();
		try {
			await this.provider.openProject(projectId, task.signal);
			if (!task.signal.aborted) await this.refresh();
		} catch (error) {
			if (!task.signal.aborted) {
				onUnexpectedError(error);
			}
		}
	}

	private async toggleSync(enabled: boolean): Promise<void> {
		if (!this.provider.setSync || this.syncTask || this.isDisposed) return;
		this.refreshTask?.abort();
		const task = this.syncTask = new AbortController();
		this.session?.interrupt();
		this.changed.fire();
		try {
			await this.provider.setSync(enabled, task.signal, async create => {
				if (task.signal.aborted || this.isDisposed) return;
				this.reset();
				await this.window.openEntry(this.entry);
				if (!task.signal.aborted && !this.isDisposed) await this.window.openConversationBrowser(create);
			});
		} catch (error) {
			if (!task.signal.aborted && !isCancellationError(error)) {
				this.error = localize('sessions.extensionChat.syncFailed', 'Could not start {0} sync. Check the plugin requirements and try again.', this.provider.title);
				this.changed.fire();
			}
		} finally {
			this.syncTask = undefined;
			if (!this.isDisposed) await this.refresh();
		}
	}

	private async refresh(): Promise<void> {
		if (!this.available || this.syncTask) return;
		const before = this.provider.catalog.get();
		const previous = before.sync;
		this.refreshTask?.abort();
		const task = this.refreshTask = new AbortController();
		try {
			await this.provider.refresh(task.signal);
			const catalog = this.provider.catalog.get();
			if (task.signal.aborted) return;
			const recovered = !!this.catalogError;
			this.catalogError = undefined;
			const sync = catalog.sync;
			if (previous && (previous.scope !== sync?.scope || previous.state === 'on' && sync?.state !== 'on')) {
				this.session?.interrupt();
				this.reset();
				if (this.window.newSessionCommand === this.entry.newSessionCommand) {
					void this.commands.executeCommand(SHOW_ASH_CHAT_COMMAND).catch(onUnexpectedError);
				}
			}
			if (sync) {
				const enabled = sync.state === 'on' || sync.state === 'waiting';
				this.updateSyncAction(enabled);
				if (sync.current && sync.current.sessionId === this.selected.get() && !this.busy) {
					this.session?.applySnapshot?.(sync.current.messages);
				}
			} else if (previous) {
				this.syncAction.clear();
				this.syncEnabled = undefined;
			}
			if (!catalog.models.some(model => model.id === this.modelId)) this.modelId = catalog.models[0]?.id;
			if (!sync || before !== catalog || recovered) this.changed.fire();
		} catch {
			if (task.signal.aborted) return;
			this.catalogError = localize('sessions.extensionChat.listFailed', 'Could not load chats from {0}.', this.provider.title);
			this.changed.fire();
		}
	}

	private detach(): void {
		this.opening?.abort();
		this.opening = undefined;
		this.contentListener.clear();
		// The sender releases a background session once its response settles.
		if (!this.session?.isInProgress) this.session?.dispose();
		this.session = undefined;
	}

	private attach(session: IChatSession): void {
		this.session = session;
		let previous: readonly ChatSessionMessage[] = [];
		const update = () => {
			const history = session.history;
			this.items = history.map((message, index) => {
				// Only the last row can change during streaming.
				if (index < history.length - 1 && previous[index] === message) return this.items[index]!;
				return this.message(message, session.isInProgress && index === history.length - 1 && message.role === 'assistant');
			});
			previous = history;
			this.selected.set(ContributedChatSessionUri.sessionId(session.sessionResource), undefined);
			this.changed.fire();
		};
		this.contentListener.value = session.onDidChange(update);
		update();
	}

	private reset(id?: string, projectId?: string): void {
		this.detach();
		this.generation++;
		this.draftText = '';
		this.error = undefined;
		this.items = [];
		this.loading = !!id;
		this.projectId = projectId;
		this.selected.set(id, undefined);
		this.draftId.set(generateUuid(), undefined);
		this.composerChanged.fire();
		this.changed.fire();
	}

	async start(projectId?: string, signal?: AbortSignal): Promise<void> {
		if (this.isDisposed || signal?.aborted) return;
		if (this.archive) return this.archive.open();
		if (!this.available && !await this.provider.connection?.connect()) return;
		if (!this.available || signal?.aborted) return;
		// The New Chat command can be invoked before the first capability list resolves.
		if (this.provider.setSync && !this.provider.catalog.get().sync) await this.refresh();
		if (!this.available || signal?.aborted) return;
		const sync = this.provider.catalog.get().sync;
		if (sync?.state === 'off') return this.toggleSync(true);
		this.reset(undefined, projectId);
		if (this.catalogError) void this.refresh();
		await this.window.openEntry(this.entry);
	}

	private async open(item: IChatSessionItem, current: () => boolean, signal: AbortSignal, sidebar?: string): Promise<void> {
		if (!this.available || !current() || signal.aborted) return;
		if (!await showChatListConversation(this.commands, this.window, this.entry.restoreCommand, signal, sidebar)
			|| !this.available || !current()) return;
		const id = ContributedChatSessionUri.sessionId(item.resource)!;
		if (id === this.selected.get() && !this.error && !this.loading) return;
		this.reset(id, item.projectId);
		const task = this.opening = new AbortController();
		const combined = AbortSignal.any([task.signal, signal]);
		try {
			const session = await this.sessions.getOrCreateChatSession(item.resource, combined);
			if (!combined.aborted) this.attach(session);
		} catch {
			if (!combined.aborted) this.error = localize('sessions.extensionChat.readFailed', 'Could not open the chat in {0}.', this.provider.title);
		} finally {
			if (this.opening === task) {
				this.opening = undefined;
				if (signal.aborted) this.reset();
				else {
					this.loading = false;
					this.changed.fire();
				}
			}
		}
	}

	private message(message: ChatSessionMessage, transient = false): IChatListItem {
		return {
			id: JSON.stringify([this.draftId.get(), message.id]), text: message.text, transient,
			type: message.role === 'assistant' ? 'agentMessage' : 'userMessage',
			label: message.role === 'assistant' ? this.provider.title : localize('sessions.extensionChat.user', 'You'),
			markdown: { supportHtml: false, linkPolicy: 'external' },
		};
	}

	get readOnlyNotice() {
		if (!this.archive) return undefined;
		const id = this.selected.get();
		const generation = this.generation;
		const archive = this.archive;
		return {
			message: this.error ?? this.catalogError ?? localize('sessions.archive.snapshot', 'Imported history is a read-only copy.'),
			action: !id || this.loading || this.error ? undefined : {
				label: localize('sessions.archive.open', 'Open {0}', this.provider.title),
				run: () => archive.open(id, () => this.generation === generation && this.window.conversationBrowserContext.get()?.id === this.source),
			},
		};
	}

	get inputState(): ChatInputState {
		const sync = this.provider.catalog.get().sync;
		const blocked = !!this.syncTask || !!sync && sync.state !== 'on' || !!this.provider.setSync && !!this.catalogError;
		const notice = sync?.state === 'waiting'
			? localize('sessions.extensionChat.waiting', 'Finish signing in to {0} in the Ash browser tab.', this.provider.title)
			: undefined;
		const models = this.provider.catalog.get().models.map(item => ({
			model: { provider: this.source, model: item.id }, displayName: item.title, longContext: null,
		}));
		return {
			draft: { text: this.draftText, files: [], readOnly: blocked || !!this.archive || this.busy || !this.available, canAttachFiles: false },
			draftIdentity: { id: this.draftId.get(), generation: this.generation },
			phase: this.loading ? 'loading' : this.busy ? 'submitting' : 'ready',
			inputBlocked: blocked || !!this.archive || this.busy || !this.available || !!this.error && !this.items.length && !!this.selected.get(),
			canInterrupt: this.busy && !this.loading, interruptKind: 'reply', status: '', error: this.error ?? this.catalogError ?? notice,
			approvalMode: 'manual', queuedMessages: 0, models, canSelectModel: !this.busy && models.length > 1,
			selectedModel: models.find(item => item.model.model === this.modelId)?.model,
			isAutomaticModel: false, slashCommands: [], skillSelectors: [], canSelectAgent: false,
		};
	}

	selectModel(model: ModelRef): void {
		if (this.busy || model.provider !== this.source || !this.provider.catalog.get().models.some(item => item.id === model.model)) return;
		this.modelId = model.model;
		this.changed.fire();
	}

	readWelcomeDraft(reader: IReader) {
		return this.selected.read(reader) === undefined && !this.items.length ? { id: this.draftId.read(reader), revision: 0 } : undefined;
	}

	setDraft(text: string): void {
		if (!this.archive && !this.busy) this.draftText = text;
	}

	async send(text: string, options?: ChatSubmissionOptions): Promise<void> {
		if (this.inputState.inputBlocked || !text.trim() || options?.signal?.aborted) throw canceled();
		if (!this.session) {
			const task = this.opening = new AbortController();
			const signal = options?.signal ? AbortSignal.any([options.signal, task.signal]) : task.signal;
			try {
				const resource = ContributedChatSessionUri.forDraft(this.provider.chatSessionType, this.draftId.get());
				const draft = await this.sessions.getOrCreateChatSession(resource, signal);
				if (signal.aborted) throw canceled();
				this.attach(draft);
			} finally {
				if (this.opening === task) this.opening = undefined;
			}
		}
		const session = this.session;
		if (!session?.requestHandler) throw canceled();
		const before = session.history;
		const scope = this.provider.connection?.scope.get();
		this.error = undefined;
		this.draftText = '';
		// Composer invalidation during navigation must not interrupt a detached reply.
		const cancel = () => { if (this.session === session) session.interrupt(); };
		options?.signal?.addEventListener('abort', cancel);
		try {
			await session.requestHandler({ text, projectId: this.projectId, modelId: this.modelId });
		} catch (error) {
			if (this.session !== session) throw canceled();
			if (session.history === before) this.draftText = text;
			if (isCancellationError(error) || options?.signal?.aborted) throw canceled();
			this.error = localize('sessions.extensionChat.sendFailed', 'Could not complete the reply from {0}.', this.provider.title);
			throw new Error(this.error);
		} finally {
			options?.signal?.removeEventListener('abort', cancel);
			if (this.session !== session) session.dispose();
			else this.changed.fire();
			if (scope === this.provider.connection?.scope.get()) void this.refresh();
		}
	}

	interrupt(): void {
		if (!this.loading) {
			this.opening?.abort();
			this.session?.interrupt();
		}
	}

	override dispose(): void {
		this.syncTask?.abort();
		this.session?.interrupt();
		this.detach();
		this.refreshTask?.abort();
		if (this.window.newSessionCommand === this.entry.newSessionCommand) {
			void this.commands.executeCommand(SHOW_ASH_CHAT_COMMAND).catch(onUnexpectedError);
		}
		super.dispose();
	}
}

/** Views are disposable. The workbench owns session content independently of the active view. */
class ExtensionChatModel extends Disposable implements ICompactChatModel {
	readonly sessionId = undefined;
	readonly threadId = undefined;
	readonly untitledSessionId = undefined;
	readonly goal = undefined;
	readonly creationKind = undefined;
	readonly commandInterpretation = 'literal';
	constructor(private readonly session: ExtensionChatSession) { super(); }
	// Text-only providers do not receive implicit workspace context or staged files.
	readonly draft: NonNullable<ICompactChatModel['draft']> = {
		setText: text => this.session.setDraft(text),
		attachFiles: async () => { throw canceled(); },
		retryFile: async () => { throw canceled(); },
		removeFile: () => { },
	};
	get onDidChange() { return this.session.onDidChange; }
	get onDidChangeComposer() { return this.session.onDidChangeComposer; }
	get composerGeneration() { return this.session.generation; }
	get inputState() { return this.session.inputState; }
	get readOnlyNotice() { return this.session.readOnlyNotice; }
	get items() { return this.session.items; }
	setCreationKind(): boolean { return false; }
	newChat(): void { void this.session.start().catch(onUnexpectedError); }
	readWelcomeDraft(reader: IReader) { return this.session.readWelcomeDraft(reader); }
	send(text: string, _skills?: unknown, _contexts?: unknown, options?: ChatSubmissionOptions) { return this.session.send(text, options); }
	async interrupt(): Promise<void> { this.session.interrupt(); }
	async selectModel(model: ModelRef): Promise<void> { this.session.selectModel(model); }
}
