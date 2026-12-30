import { DeferredPromise, raceCancellationError } from '../../../../../base/common/async.js';
import { type CancellationToken, throwIfCancelled, withAbortSignal } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { canceled } from '../../../../../base/common/errors.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { autorun, observableValue } from '../../../../../base/common/observable.js';
import type { URI } from '../../../../../base/common/uri.js';
import { PositionOffsetTransformer } from '../../../../../editor/common/core/text/positionToOffset.js';
import { localize2 } from '../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IAgentHostInputCompletionService } from '../../../../../platform/agentHost/common/agentService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { AuxiliaryBarHasActiveViewsContext, AuxiliaryBarVisibleContext, ChatPartVisibleContext, EditorAreaHiddenByChatContext, IsAuxiliaryWindowContext, TitleBarRightSideBarShowsChatContext } from '../../../../common/contextkeys.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../common/contributions.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { getSkillUri } from '../../common/skillSelectors.js';
import { LocalChatSessionUri } from '../../common/model/chatUri.js';
import { isTriggerCharacterPrefix } from '../widget/input/editor/chatInputCompletionUtils.js';
import { IChatSessionsService, type IChatInputCompletionItem, type IChatInputCompletionsParams, type IChatInputCompletionsResult, type IChatSession, type IChatSessionContentProvider, type IChatSessionItemController } from '../../common/chatSessionsService.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { CHAT_VIEW_CONTAINER_ID, CHAT_VIEW_ID, OPEN_CHAT_COMMAND_ID } from '../../common/chat.js';

/** The Code host registers its Chat view command; Sessions retains its own navigation. */
export function registerChatSessionsActions(): void {
	registerWorkbenchContribution('workbench.contrib.chatTitleBar', WorkbenchPhase.BlockRestore, accessor => {
		const context = accessor.get(IContextKeyService);
		const target = TitleBarRightSideBarShowsChatContext.bindTo(context);
		// The existing right side bar control can open Chat when the secondary side bar has no view to show.
		const showChat = ContextKeyExpr.and(
			ChatContextKeys.enabled.isEqualTo(true),
			AuxiliaryBarHasActiveViewsContext.isEqualTo(false),
			AuxiliaryBarVisibleContext.isEqualTo(false),
		);
		const keys = new Set(showChat?.keys());
		const lifetime = new DisposableStore();
		const update = (): void => target.set(context.contextMatchesRules(showChat));
		update();
		lifetime.add(context.onDidChangeContext(event => {
			if (event.affectsSome(keys)) update();
		}));
		lifetime.add(toDisposable(() => target.reset()));
		return lifetime;
	});
	registerAction2(class OpenChatAction extends Action2 {
		constructor() {
			super({
				id: OPEN_CHAT_COMMAND_ID,
				precondition: ChatContextKeys.enabled.isEqualTo(true),
				title: localize2({ bundle: 'ash.sessions', key: 'command.OpenChatAction' }, 'Open Chat'),
				icon: Lxicon.chat,
				f1: true,
			});
		}

		override run(accessor: ServicesAccessor): Promise<boolean> {
			if (accessor.get(IConfigurationService).getValue<boolean>(ChatAIDisabledSettingId)) return Promise.resolve(false);
			return accessor.get(IViewsService).focusView(CHAT_VIEW_ID);
		}
	});
	registerAction2(class ToggleChatAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.toggleChat',
				title: localize2({ bundle: 'ash.actions', key: 'toggleChat' }, 'Toggle Chat'),
				icon: Lxicon.layoutSidebarRightOff,
				toggled: { condition: ChatPartVisibleContext.isEqualTo(true), icon: Lxicon.layoutSidebarRight },
				precondition: ChatContextKeys.enabled.isEqualTo(true),
				menu: {
					id: MenuId.TitleBar,
					when: ContextKeyExpr.and(IsAuxiliaryWindowContext.isEqualTo(false), TitleBarRightSideBarShowsChatContext.isEqualTo(true)),
					group: 'navigation',
					order: 10,
				},
				f1: true,
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			if (accessor.get(IConfigurationService).getValue<boolean>(ChatAIDisabledSettingId)) return;
			const views = accessor.get(IViewsService);
			if (views.isViewContainerVisible(CHAT_VIEW_CONTAINER_ID)) {
				views.closeViewContainer(CHAT_VIEW_CONTAINER_ID);
			} else {
				await views.focusView(CHAT_VIEW_ID);
			}
		}
	});
	registerAction2(class CloseChatAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.closeChat',
				title: localize2({ bundle: 'ash.actions', key: 'hideChat' }, 'Hide Chat'),
				icon: Lxicon.close,
				precondition: ChatPartVisibleContext.isEqualTo(true),
				menu: { id: MenuId.ChatHostTitle, group: 'navigation', order: 50 },
				f1: true,
			});
		}

		override run(accessor: ServicesAccessor): void {
			accessor.get(IViewsService).closeViewContainer(CHAT_VIEW_CONTAINER_ID);
		}
	});
	registerAction2(class ToggleExpandedChatAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.toggleExpandedChat',
				title: localize2({ bundle: 'ash.actions', key: 'expandChat' }, 'Expand Chat'),
				icon: Lxicon.screenFull,
				toggled: {
					condition: EditorAreaHiddenByChatContext.isEqualTo(true),
					title: localize2({ bundle: 'ash.actions', key: 'restoreChatWidth' }, 'Restore Chat Width'),
					icon: Lxicon.screenNormal,
				},
				precondition: ChatPartVisibleContext.isEqualTo(true),
				menu: { id: MenuId.ChatHostTitle, group: 'navigation', order: 40 },
				f1: true,
			});
		}

		override run(accessor: ServicesAccessor): void {
			const layout = accessor.get(IWorkbenchLayoutService);
			layout.setEditorHiddenByChat(!layout.isEditorHiddenByChat());
		}
	});
}

interface PendingSession {
	readonly controller: AbortController;
	readonly result: Promise<IChatSession>;
	waiters: number;
}

export class ChatSessionsService extends Disposable implements IChatSessionsService {
	declare readonly _serviceBrand: undefined;
	readonly itemControllers = observableValue<readonly IChatSessionItemController[]>(this, []);
	private readonly providers = new Map<string, IChatSessionContentProvider>();
	private readonly sessions = new ResourceMap<{ session: IChatSession; listeners: DisposableStore; }>();
	private readonly pending = new ResourceMap<PendingSession>();
	private readonly registrations = this._register(new DisposableStore());

	private readonly schemes = this._register(new Emitter<{ added: string[]; removed: string[]; changed?: string[]; }>());
	readonly onDidChangeContentProviderSchemes = this.schemes.event;

	constructor(
		@IAgentHostInputCompletionService private readonly host: IAgentHostInputCompletionService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
	) {
		super();
		this._register(Event.any(host.onDidChangeConnection, workspace.onDidChangeWorkspace)(() => {
			this.schemes.fire({ added: [], removed: [], changed: [LocalChatSessionUri.scheme] });
		}));
	}

	getContentProviderSchemes(): string[] {
		return [LocalChatSessionUri.scheme, ...this.providers.keys()];
	}

	async getChatInputCompletionTriggerCharacters(sessionType: string): Promise<readonly string[] | undefined> {
		if (sessionType === LocalChatSessionUri.scheme) return this.host.getAllTriggerCharacters?.() ?? this.host.getTriggerCharacters();
		return this.providers.get(sessionType)?.provideChatInputCompletionTriggerCharacters?.();
	}

	async provideChatInputCompletions(resource: URI, params: IChatInputCompletionsParams, token: CancellationToken): Promise<IChatInputCompletionsResult | undefined> {
		throwIfCancelled(token);
		if (resource.scheme !== LocalChatSessionUri.scheme) {
			const provider = this.providers.get(resource.scheme);
			const result = await provider?.provideChatInputCompletions?.(resource, params, token);
			return !token.isCancellationRequested && provider === this.providers.get(resource.scheme) ? result : undefined;
		}
		const conversation = LocalChatSessionUri.parse(resource);
		if (!conversation && (resource.path !== '/draft' || resource.authority || resource.fragment)) return undefined;
		const draftProviderId = resource.query || undefined;
		// The window advertises the union of connected hosts. Only the owning host can answer this token.
		const prefix = params.text.slice(0, params.offset);
		if (!isTriggerCharacterPrefix(prefix.slice(prefix.lastIndexOf('\n') + 1), this.host.getTriggerCharacters(conversation?.sessionId, draftProviderId))) return undefined;
		const workspace = this.workspace.getWorkspace();
		const items = await withAbortSignal(token, signal => this.host.complete({
			...params, ...conversation,
			directories: workspace.folders.map(folder => ({ resource: folder.uri, target: { type: 'workspace', dirId: folder.id } })),
		}, signal, draftProviderId));
		if (token.isCancellationRequested || workspace !== this.workspace.getWorkspace()) return undefined;
		const positions = new PositionOffsetTransformer(params.text);
		return {
			items: items.map(({ start, end, insertText, label, detail, preselect, value }): IChatInputCompletionItem => {
				const item = { insertText, label, detail, preselect, start: positions.getPosition(start), end: positions.getPosition(end) };
				switch (value.kind) {
					case 'resource': return { ...item, attachment: { kind: 'resource', uri: value.resource, displayName: label, isDirectory: value.isDirectory } };
					case 'skill': return { ...item, attachment: { kind: 'skill', uri: getSkillUri(value.skill, conversation?.sessionId), skill: value.skill, displayName: label, description: detail } };
					case 'command': return { ...item, attachment: { kind: 'command', command: insertText.trim(), description: detail ?? label } };
				}
			})
		};
	}

	registerChatSessionItemController(type: string, controller: IChatSessionItemController): IDisposable {
		if (type !== controller.chatSessionType || this.itemControllers.get().some(item => item.chatSessionType === type)) {
			throw new Error('Invalid or duplicate chat session controller');
		}
		const store = this.registrations.add(new DisposableStore());
		const invalidate = () => {
			this.release(type);
			controller.clear();
		};
		const connection = controller.connection;
		if (connection) {
			let scope = connection.scope.get();
			store.add(autorun(reader => {
				const next = connection.scope.read(reader);
				if (next === scope) return;
				scope = next;
				invalidate();
			}));
		}
		if (controller.archive) store.add(controller.onDidChangeChatSessionItems(invalidate));
		store.add(toDisposable(() => {
			this.itemControllers.set(this.itemControllers.get().filter(item => item !== controller), undefined);
			invalidate();
		}));
		this.itemControllers.set([...this.itemControllers.get(), controller], undefined);
		return toDisposable(() => {
			this.registrations.delete(store);
			store.dispose();
		});
	}

	registerChatSessionContentProvider(scheme: string, provider: IChatSessionContentProvider): IDisposable {
		this.assertNotDisposed();
		if (scheme === LocalChatSessionUri.scheme || this.providers.has(scheme)) throw new Error('Duplicate chat session content provider');
		this.providers.set(scheme, provider);
		const listener = provider.onDidChangeChatInputCompletionTriggerCharacters?.(() => {
			this.schemes.fire({ added: [], removed: [], changed: [scheme] });
		});
		if (listener) this.registrations.add(listener);
		this.schemes.fire({ added: [scheme], removed: [] });
		return toDisposable(() => {
			if (this.providers.get(scheme) !== provider) return;
			if (listener && this.registrations.delete(listener)) listener.dispose();
			this.providers.delete(scheme);
			this.release(scheme);
			this.schemes.fire({ added: [], removed: [scheme] });
		});
	}

	private release(scheme: string): void {
		for (const [resource, pending] of this.pending) {
			if (resource.scheme !== scheme) continue;
			this.pending.delete(resource);
			pending.controller.abort();
		}
		for (const [resource, entry] of this.sessions) {
			if (resource.scheme !== scheme) continue;
			// Host snapshots buffer events. A disposed emitter may never deliver onWillDispose.
			this.sessions.delete(resource);
			entry.listeners.dispose();
			entry.session.dispose();
		}
	}

	async getOrCreateChatSession(resource: URI, signal: AbortSignal): Promise<IChatSession> {
		throwIfCancelled(signal);
		const existing = this.sessions.get(resource);
		if (existing) return existing.session;
		const provider = this.providers.get(resource.scheme);
		if (!provider || this.isDisposed) throw canceled();
		let pending = this.pending.get(resource);
		if (!pending) {
			const controller = new AbortController();
			const result = new DeferredPromise<IChatSession>();
			pending = { controller, result: result.p, waiters: 0 };
			this.pending.set(resource, pending);
			result.settleWith(this.resolve(resource, provider, controller.signal));
		}

		// Each caller can leave independently. Only the last waiter cancels the shared read.
		pending.waiters++;
		try {
			const session = await raceCancellationError(pending.result, AbortSignal.any([signal, pending.controller.signal]));
			if (this.sessions.get(session.sessionResource)?.session !== session) throw canceled();
			return session;
		} finally {
			if (--pending.waiters === 0 && this.pending.get(resource) === pending) {
				this.pending.delete(resource);
				pending.controller.abort();
			}
		}
	}

	private async resolve(resource: URI, provider: IChatSessionContentProvider, signal: AbortSignal): Promise<IChatSession> {
		try {
			const session = await provider.provideChatSessionContent(resource, signal);
			if (signal.aborted) {
				session.dispose();
				throw canceled();
			}
			// A draft may have committed to this URI during the read.
			const existing = this.sessions.get(resource);
			if (existing) {
				session.dispose();
				return existing.session;
			}
			const listeners = new DisposableStore();
			const entry = { session, listeners };
			let key = resource;
			this.sessions.set(key, entry);
			listeners.add(session.onDidChange(() => {
				// The first successful response assigns a durable resource to a draft.
				if (key === session.sessionResource || this.sessions.has(session.sessionResource)) return;
				this.sessions.delete(key);
				key = session.sessionResource;
				this.sessions.set(key, entry);
			}));
			listeners.add(session.onWillDispose(() => {
				this.sessions.delete(key);
				listeners.dispose();
			}));
			return session;
		} finally {
			if (this.pending.get(resource)?.controller.signal === signal) this.pending.delete(resource);
		}
	}

	override dispose(): void {
		for (const scheme of this.providers.keys()) this.release(scheme);
		this.providers.clear();
		super.dispose();
	}
}

registerSingleton(IChatSessionsService, ChatSessionsService, InstantiationType.Delayed);
