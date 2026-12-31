import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableFromEvent, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { IAppServerApi } from '../../../../platform/agentHost/common/appServerApi.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { ReconnectAppServerCommandId } from '../../../../workbench/contrib/remote/browser/remoteActions.js';
import type { SessionChangesEditor } from '../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditor.js';
import { openThreadChanges } from '../../../../workbench/contrib/sessions/browser/chat/sessionTurnChanges.js';
import { chatTurnChanges } from '../../../../workbench/contrib/sessions/common/sessionModel.js';
import { ISessionChangesService } from '../../../../workbench/services/sessions/common/sessionChangesService.js';
import { showSessionsPicker } from '../../../../workbench/contrib/sessions/browser/sessionsActions.js';
import { isInlineFollowUp } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { getAgentWindowMode } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { SessionsTitlebarPart } from '../titlebarPart.js';

export type MobileSurface = 'sessions' | 'sidebar' | 'customview' | 'editor';

/** The same leading button opens navigation and returns from the covering surface. */
export class MobileTitlebarPart extends SessionsTitlebarPart {
	override get minimumHeight(): number { return 52; }
	readonly setWindowModeControlHidden: (hidden: boolean) => void;
	readonly setSurface: (surface: MobileSurface) => void;
	readonly focusNavigation: () => void;
	readonly review = observableValue<SessionChangesEditor | undefined>(this, undefined);

	constructor(
		container: HTMLElement,
		navigate: () => void,
		@IThemeService themes: IThemeService,
		@IStorageService storage: IStorageService,
		@IInstantiationService services: IInstantiationService,
		@IContextKeyService context: IContextKeyService,
		@ICommandService commands: ICommandService,
		@ISessionsService sessions: ISessionsService,
	) {
		super(container, themes, storage, 0);
		this.domNode.classList.add('ash-mobile-titlebar');
		this.domNode.style.height = this.minimumHeight + 'px';
		const button = { ...defaultButtonStyles, presentation: 'quiet' as const, iconOnly: true, label: '' };
		const leading = this._register(new Button(this.contentDomNode, { ...button, onClick: navigate }));
		this.focusNavigation = () => leading.element.focus({ preventScroll: true });
		const encryption = globalThis.ashWebWorkbenchHost?.encryptedMobileSession ? this._register(new Button(this.contentDomNode, {
			...button, icon: Lxicon.lock,
			onClick: () => services.get(IDialogService).info(
				localize('sessions.mobile.encrypted', 'End-to-end encrypted'),
				localize('sessions.mobile.encryptionDetail', 'The phone and desktop encrypt session content. The relay can see connection times and traffic size. To disconnect this phone, choose Stop Access on the desktop.'),
			),
		})) : undefined;
		const title = h(container.ownerDocument, 'div', { className: 'ash-mobile-session-title' });
		const modeHost = h(container.ownerDocument, 'div');
		this.contentDomNode.append(title, modeHost);
		const caption = h(container.ownerDocument, 'span');
		title.append(caption);
		const threads = this._register(new Button(title, {
			...defaultButtonStyles, presentation: 'quiet', icon: Lxicon.chevronDown, label: '',
			onClick: () => { void pickThread().catch(onUnexpectedError); },
		}));
		threads.element.setAttribute('aria-haspopup', 'dialog');
		const mode = this.createModeControl(modeHost, getAgentWindowMode(context), services, 'label');
		let surface: MobileSurface = 'sessions';
		const search = this._register(new Button(this.contentDomNode, {
			...button, icon: Lxicon.search, label: localize('sessions.list.search', 'Search sessions'),
			onClick: () => showSessionsPicker(services, () => {
				if (!this.isDisposed && surface === 'sidebar') navigate();
			}),
		}));
		const reviewTitle = h(container.ownerDocument, 'div', { className: 'ash-mobile-review-title' });
		this.contentDomNode.append(reviewTitle);
		const changes = this._register(new Button(this.contentDomNode, {
			...button, iconOnly: false, icon: Lxicon.diffChanges,
			onClick: () => {
				const selection = host.selection.get();
				if (selection?.kind !== 'session') return;
				const { session, threadId } = selection.active;
				void openThreadChanges(services.get(ISessionChangesService), session.sessionId, threadId).catch(onUnexpectedError);
			},
		}));
		changes.element.classList.add('ash-mobile-changes');
		const goToFile = this._register(new Button(this.contentDomNode, {
			...button, icon: Lxicon.search,
			onClick: () => { void this.review.get()?.goToFile().catch(onUnexpectedError); },
		}));
		goToFile.element.setAttribute('aria-haspopup', 'dialog');
		const fold = this._register(new Button(this.contentDomNode, {
			...button, onClick: () => this.review.get()?.toggleCollapseAll(),
		}));
		const retry = this._register(new Button(this.contentDomNode, {
			...button, icon: Lxicon.refresh, onClick: () => { void this.review.get()?.reload().catch(onUnexpectedError); },
		}));
		let count = 0;
		const create = this._register(new Button(this.contentDomNode, {
			...button, icon: Lxicon.addLarge,
			onClick: () => {
				void commands.executeCommand('sessions.newSession').then(() => {
					if (!this.isDisposed && surface === 'sidebar') navigate();
				}, onUnexpectedError);
			},
		}));
		const recovery = services.getOptional(IAppServerApi)?.recovery;
		const connection = this._register(new Button(this.contentDomNode, {
			...button, iconOnly: false,
			onClick: () => { void commands.executeCommand(ReconnectAppServerCommandId).catch(onUnexpectedError); },
		}));
		connection.element.classList.add('ash-mobile-connection');
		connection.element.setAttribute('aria-live', 'polite');
		let hideMode = false;
		const refresh = () => {
			const drawer = surface === 'sidebar';
			modeHost.hidden = !drawer || hideMode;
			search.hidden = !drawer;
			search.label = localize('sessions.list.search', 'Search sessions');
			title.hidden = surface !== 'sessions';
			changes.hidden = title.hidden || !count;
			const status = recovery?.status;
			connection.hidden = !status || status === 'idle';
			if (encryption) {
				encryption.hidden = !connection.hidden || title.hidden;
				encryption.label = localize('sessions.mobile.encrypted', 'End-to-end encrypted');
			}
			connection.enabled = status === 'failed';
			connection.icon = status === 'recovering' || status === 'failed' ? Lxicon.refresh : Lxicon.warning;
			connection.label = status === 'failed' ? localize('appServer.reconnect', 'Reconnect')
				: status === 'recovering' ? localize('sessions.mobile.reconnecting', 'Reconnecting…')
					: status === 'unavailable' ? localize('sessions.mobile.newLink', 'Open a new link')
						: localize('sessions.mobile.offline', 'Offline');
			create.hidden = !connection.hidden || !drawer && surface !== 'sessions';
			leading.icon = surface === 'sessions' ? Lxicon.layoutSidebarLeftOff : Lxicon.chevronLeftLarge;
			leading.label = surface === 'sessions' ? localize({ bundle: 'ash', key: 'sessions.navigation.showSidebar' }, 'Show sidebar')
				: drawer ? localize({ bundle: 'ash', key: 'sessions.navigation.hideSidebar' }, 'Hide sidebar') : localize({ bundle: 'ash', key: 'sessions.navigation.back' }, 'Back');
		};
		this.setSurface = next => { surface = next; refresh(); };
		this.setWindowModeControlHidden = hidden => { hideMode = hidden; refresh(); };
		const windowMode = observableFromEvent(this, context.onDidChangeContext, () => getAgentWindowMode(context));
		const host = sessions.gridHost;
		const visibleThreads = derived(reader => {
			const session = host.session.read(reader);
			if (!session || session.isArchived.read(reader)) return [];
			return session.chats.read(reader).filter(chat => chat.isArchived.read(reader) === false && !isInlineFollowUp(chat.origin.read(reader)));
		});
		const pickThread = async () => {
			const session = host.session.get();
			if (!session || session.isArchived.get()) return;
			const active = host.chat.get();
			const revision = sessions.navigationRevision;
			const mode = windowMode.get();
			const items = visibleThreads.get()
				.map(chat => ({ label: chat.title.get() || session.title.get(), threadId: chat.threadId }));
			const selected = await services.get(IQuickInputService).pick(items, {
				placeHolder: localize('sessions.history.placeholder', 'Select a chat or session'),
				activeItem: items.find(item => item.threadId === active?.threadId), sortByLabel: false,
			});
			if (!selected || selected.threadId === active?.threadId || this.isDisposed || surface !== 'sessions'
				|| sessions.navigationRevision !== revision || mode !== windowMode.get() || host.session.get() !== session
				|| !visibleThreads.get().some(chat => chat.threadId === selected.threadId)) return;
			if (mode === 'chat') sessions.selectChatThread(session.sessionId, selected.threadId);
			else await sessions.openSession(session.sessionId, selected.threadId);
		};
		if (recovery) this._register(recovery.onDidChange(refresh));
		this._register(onDidChangeLanguage(refresh));
		const language = observableSignalFromEvent(this, onDidChangeLanguage);
		this._register(autorun(reader => {
			language.read(reader);
			const pane = this.review.read(reader);
			const state = pane?.changesView.state.read(reader);
			const files = state?.summary?.files;
			reviewTitle.hidden = !state;
			reviewTitle.textContent = state ? state.label + (files ? ' · ' + files : '') : '';
			goToFile.hidden = !files || files < 2;
			goToFile.label = localize('sessions.changes.goToFile', 'Go to File');
			fold.hidden = !files;
			const expand = pane?.allCollapsed.read(reader);
			fold.icon = expand ? Lxicon.expandFiles : Lxicon.collapseFiles;
			fold.label = expand ? localize('sessions.changes.expandAllFiles', 'Expand All Files') : localize('sessions.changes.collapseAllFiles', 'Collapse All Files');
			retry.hidden = !state || state.pending || !!files;
			retry.label = localize('sessions.changes.reload', 'Reload');
		}));
		this._register(autorun(reader => {
			language.read(reader);
			const current = windowMode.read(reader);
			mode.setSelection(current);
			const newLabel = current === 'code' ? localize({ bundle: 'ash', key: 'sessions.activity.newSession' }, 'New Session')
				: localize({ bundle: 'ash', key: 'sessions.activity.newChat' }, 'New Chat');
			create.label = newLabel;
			const selection = host.selection.read(reader);
			const session = host.session.read(reader);
			count = current === 'code' && selection?.kind === 'session' ? chatTurnChanges(host.chat.read(reader))?.changesSummary.read(reader)?.files ?? 0 : 0;
			changes.hidden = surface !== 'sessions' || !count;
			changes.label = String(count);
			changes.element.setAttribute('aria-label', localize('sessions.changes.count', '{0} changed files', count));
			const multiple = selection?.kind === 'session' && visibleThreads.read(reader).length > 1;
			caption.hidden = multiple;
			threads.hidden = !multiple;
			if (multiple) caption.textContent = '';
			else threads.label = '';
			if (selection?.kind === 'untitled') {
				caption.textContent = selection.session.automaticTitle ? newLabel : selection.session.title || newLabel;
				return;
			}
			const label = session?.title.read(reader);
			const chat = host.chat.read(reader)?.title.read(reader);
			if (multiple) threads.label = label && chat && chat !== label ? label + ' · ' + chat : chat || label || newLabel;
			else caption.textContent = chat || label || newLabel;
		}));
		refresh();
	}
}
