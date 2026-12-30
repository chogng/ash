import { addDisposableListener, getWindow } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, autorunWithStore, observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IChatWorkspaceListModel } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import { IArtifactCatalogService } from '../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { createLibraryArtifactCatalog } from '../../artifact/browser/artifactCatalog.js';
import type { ILibrarySectionHost, ILibrarySectionWidget } from '../../library/browser/library.js';
import { createLibraryMessage, LibraryItem } from '../../library/browser/libraryWidgets.js';
import { RecentChats, type RecentChatRenderer } from '../../projects/browser/views/projectRecents.js';
import { chatArtifactPreviews } from './chatArtifactPreviews.js';
import './chatsWidget.css';

export class ChatsWidget extends Disposable implements ILibrarySectionWidget {
	static get title(): string { return localize('sessions.list.chats', 'Chats'); }
	private readonly visible = observableValue(this, false);
	private readonly results: HTMLElement;

	constructor(
		{ viewport, search, actions, content, panelId, getViewState, getShared, createItems }: ILibrarySectionHost,
		@IInstantiationService instantiation: IInstantiationService,
		@IStorageService storage: IStorageService,
		@IArtifactCatalogService files: IArtifactCatalogService,
		@IChatWorkspaceListModel model: IChatWorkspaceListModel,
		@ICommandService commands: ICommandService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		this.results = content;
		content.classList.add('ash-library-chats');
		actions.classList.add('ash-catalog-tools');
		this._register(new Button(actions, {
			...defaultButtonStyles, presentation: 'primary', icon: Lxicon.addLarge,
			label: localize('sessions.library.chatNew', 'New'), ariaLabel: localize('sessions.library.newChat', 'New chat'),
			onClick: () => void commands.executeCommand('sessions.newSession').catch(error => notifications.error(error)),
		}));
		const input = this._register(new InputBox(search, {
			presentation: 'search',
			ariaLabel: localize('sessions.library.searchChats', 'Search chats'),
			ariaControls: panelId,
		}));
		const { ownerDocument } = viewport;
		const message = createLibraryMessage(ownerDocument);
		const rows = createItems('list');
		content.append(rows, message);
		const preview = chatArtifactPreviews(getShared(createLibraryArtifactCatalog), storage, files);
		const render: RecentChatRenderer = (initial, time, onOpen, store) => {
			const item = store.add(instantiation.createInstance(LibraryItem, rows, {
				title: initial.title, detail: time, describeByDetail: false, onOpen,
			}));
			store.add(preview(item.createPreview(), initial));
			return {
				element: item.element, button: item.button, heading: item.element,
				toolbarPresentation: item.toolbarPresentation, update: row => item.setTitle(row.title),
			};
		};
		const state = getViewState({ query: '' });
		input.value = state.query;
		const query = observableValue(this, state.query.trim().toLocaleLowerCase());
		this._register(input.onDidChange(value => {
			state.query = value;
			query.set(value.trim().toLocaleLowerCase());
		}));
		this._register(autorunWithStore((reader, store) => {
			if (!this.visible.read(reader)) return;
			store.add(model.attach(getWindow(viewport), () => this.visible.get()));
			const list = store.add(instantiation.createInstance(RecentChats, rows, render));
			store.add(autorun(r => {
				const snapshot = model.snapshot.read(r);
				const filter = query.read(r);
				// Pinned, grouped and project rows can all point to the same conversation.
				const chats = snapshot.sections.flatMap(section => [...section.rows, ...section.projects.flatMap(project => project.rows)]);
				chats.push(...(snapshot.forkEntries ?? []));
				const matches = chats.filter(chat => chat.title.toLocaleLowerCase().includes(filter));
				list.setRows(matches);
				message.hidden = matches.length > 0;
				message.textContent = snapshot.loading ? localize('sessions.library.loadingChats', 'Loading chats…')
					: filter ? localize('sessions.library.noMatches', 'No matching chats.') : localize('sessions.library.noChats', 'Your chats will appear here.');
			}));
			store.add(addDisposableListener(viewport, 'scroll', () => {
				if (viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 100) model.loadMore?.();
			}));
		}));
	}

	setVisible(visible: boolean): void { this.visible.set(visible); }

	getAccessibilityHelp(): string {
		return localize('sessions.chats.catalogHelp', 'In Chats, search by title and press Enter on a chat to open it.');
	}

	getAccessibleContent(): string {
		return [ChatsWidget.title, this.results.innerText].join('\n');
	}
}
