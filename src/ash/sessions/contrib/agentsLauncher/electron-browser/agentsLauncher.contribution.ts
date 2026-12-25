import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { operatingSystem, isWindows } from '../../../../base/common/platform.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import type { INativeHostApi } from '../../../../platform/native/common/nativeHost.js';
import { INativeHostService } from '../../../../workbench/common/services.js';
import { IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IChatViewFactory } from '../../../../workbench/contrib/sessions/browser/chat/chatViewFactory.js';
import type { NewChatView } from '../../../../workbench/contrib/sessions/browser/chat/newChatView.js';
import { IAuxiliaryWindowService } from '../../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { canUseTransparentLauncher } from './agentsLauncher.js';
import './media/agentsLauncher.css';

export const IAgentsLauncherService = createDecorator<IAgentsLauncherService>('agentsLauncherService');

export interface IAgentsLauncherService {
	readonly _serviceBrand: undefined;
	readonly isVisible: IObservable<boolean>;
	show(): Promise<void>;
	hide(): Promise<void>;
	toggle(): Promise<void>;
	sendInBackground(): Promise<void>;
}

class AgentsLauncherService extends Disposable implements IAgentsLauncherService {
	declare readonly _serviceBrand: undefined;
	readonly isVisible = observableValue(this, false);
	private readonly popup = this._register(new MutableDisposable<DisposableStore>());
	private readonly draft = this._register(new MutableDisposable<NewChatView>());
	private readonly content = h(document, 'section', { className: 'ash-agents-launcher' });
	private generation = 0;
	private sending = false;

	constructor(
		@IAuxiliaryWindowService private readonly windows: IAuxiliaryWindowService,
		@IChatViewFactory private readonly views: IChatViewFactory,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionsService private readonly navigation: ISessionsService,
		@IChatWidgetService private readonly widgets: IChatWidgetService,
		@INativeHostService private readonly host: INativeHostApi,
		@ILogService private readonly log: ILogService,
	) {
		super();
		if (isWindows) {
			this._register(host.onDidChangeGPUCompositing(() => {
				// Windows cannot change the transparency of an existing BrowserWindow.
				if (this.popup.value) void this.show().catch(error => log.warn('Launcher refresh failed', error));
			}));
		}
	}

	async toggle(): Promise<void> {
		return this.popup.value ? this.hide() : this.show();
	}

	async hide(): Promise<void> {
		this.generation++;
		this.popup.clear();
	}

	async show(): Promise<void> {
		const generation = ++this.generation;
		const lifetime = new DisposableStore();
		this.popup.value = lifetime;
		try {
			const transparent = await canUseTransparentLauncher(operatingSystem, this.host, this.log);
			if (lifetime.isDisposed) return;
			const title = localize('agentsLauncher.title', 'Agents Launcher');
			const popup = await this.windows.open({ title, width: 660, height: 240, alwaysOnTop: true, frameless: true, transparent });
			if (lifetime.isDisposed) { popup.dispose(); return; }
			lifetime.add(toDisposable(() => {
				this.isVisible.set(false);
				this.draft.value?.setVisible(false);
				document.adoptNode(this.content);
				if (!popup.window.closed) popup.dispose();
			}));
			lifetime.add(popup.onDidClose(() => { if (generation === this.generation) void this.hide(); }));
			const doc = popup.window.document;
			doc.documentElement.classList.toggle('ash-launcher-transparent', transparent);
			popup.container.classList.add('ash-launcher-window');
			const header = h(doc, 'header');
			const label = h(doc, 'span');
			label.id = 'ash-agents-launcher-title';
			label.textContent = title;
			const close = h(doc, 'button');
			close.textContent = '×';
			close.setAttribute('aria-label', localize('agentsLauncher.close', 'Close Agents Launcher'));
			header.append(label, close);
			popup.container.append(header, this.content);
			lifetime.add(addDisposableListener(close, 'click', () => void this.hide()));
			lifetime.add(addDisposableListener(doc, 'keydown', event => {
				if (!event.defaultPrevented && !event.isComposing && event.key === 'Escape') {
					event.preventDefault();
					void this.hide();
				}
			}));
			this.content.setAttribute('aria-labelledby', label.id);
			const session = this.draft.value ?? this.views.createSessionChatView(this.content, {
				panelId: 'agents-launcher',
				selection: { kind: 'untitled', session: this.sessions.createNewSession('', undefined, undefined, false).composer! },
				input: { layout: 'compact-without-footer', draftScope: 'agents-launcher' },
				createNewSession: () => { void this.hide(); },
				onDidChangeInfo: () => popup.layout(),
			});
			this.draft.value = session;
			session.setVisible(true);
			lifetime.add(session.model.onDidChange(() => {
				const { sessionId, threadId } = session.model;
				if (this.sending || !sessionId || !threadId || !session.hasConversation) return;
				queueMicrotask(() => {
					if (lifetime.isDisposed || this.sending) return;
					void this.hide();
					this.draft.clear();
					void this.navigation.openThread(sessionId, threadId).catch(error => this.log.warn('Unable to reveal launcher session', error));
				});
			}));
			this.isVisible.set(true);
			await popup.focus();
			if (!lifetime.isDisposed) session.focus();
		} catch (error) {
			if (generation === this.generation) await this.hide();
			throw error;
		}
	}

	async sendInBackground(): Promise<void> {
		const session = this.draft.value;
		if (!this.isVisible.get() || this.sending || !session) return;
		const widget = this.widgets.getAllWidgets().find(candidate => session.element.contains(candidate.domNode));
		if (!widget) return;
		this.sending = true;
		try { await widget.acceptInput(undefined, { background: true }); }
		finally { this.sending = false; }
	}
}

registerSingleton(IAgentsLauncherService, AgentsLauncherService, InstantiationType.Delayed);
CommandsRegistry.register('workbench.action.hideAgentsLauncher', accessor => accessor.get(IAgentsLauncherService).hide());
CommandsRegistry.register('workbench.action.agentsLauncher.sendInBackground', accessor => accessor.get(IAgentsLauncherService).sendInBackground());

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.agentsLauncher', title: localize2('showAgentsLauncher', 'Show Agents Launcher'),
			f1: true,
		});
	}
	override run(accessor: ServicesAccessor): Promise<void> { return accessor.get(IAgentsLauncherService).toggle(); }
});
