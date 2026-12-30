import { addDisposableListener } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { AnythingQuickAccessProviderRunOptions } from '../../../../platform/quickinput/common/quickAccess.js';
import { IQuickInputService, QuickInputHideReason, QuickInputType, type IQuickPick, type IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import type { FileSearchFolder } from '../../../../platform/search/common/fileSearch.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { InChatWindowContext } from '../../../../workbench/contrib/chatWindow/browser/chatWindowContextKeys.js';
import { SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { buildAgentHostSessionWorkspace } from '../../../../workbench/contrib/sessions/common/agentHostSessionWorkspace.js';
import { chatExecutionWorkspace, sessionFileWorkspaces, sessionWorkspaceUri } from '../../../../workbench/services/sessions/common/session.js';
import { ChatConversationPageContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { type SessionsViewSelection, referenceForSelection, referenceKey } from '../../../../workbench/services/sessions/browser/visibleSessions.js';

const codeFiles = SessionsCodeEditorContext.isEqualTo(true);
export const sessionFileSearchWhen = ContextKeyExpr.or(codeFiles, ChatConversationPageContext.isEqualTo(true), InChatWindowContext.isEqualTo(true));
const searchLabel = () => localize('sessions.emptyFileEditor.searchFiles', 'Search files');

interface SearchOptions {
	readonly groupId?: number;
	readonly anchor?: HTMLElement;
	readonly value?: string;
}

export interface ISessionFileSearchService {
	readonly _serviceBrand: undefined;
	show(options: SearchOptions): IQuickPick<IQuickPickItem> | undefined;
}

export const ISessionFileSearchService = createServiceIdentifier<ISessionFileSearchService>('sessionFileSearchService');

/** Captures the current session directory for the entire Quick Access request. */
export class SessionFileSearchService extends Disposable implements ISessionFileSearchService {
	declare readonly _serviceBrand: undefined;
	private readonly active = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		@IChatWindowService private readonly windows: IChatWindowService,
		@ISessionHostService private readonly hosts: ISessionHostService,
		@ISessionsService private readonly sessions: ISessionsService,
		@IAgentWindowService private readonly entries: IAgentWindowService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IUriIdentityService private readonly uriIdentity: IUriIdentityService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@INotificationService private readonly notifications: INotificationService,
	) { super(); }

	show({ groupId, anchor, value = '' }: SearchOptions): IQuickPick<IQuickPickItem> | undefined {
		const windows = this.windows;
		const popup = groupId === undefined ? windows.activeWindow : windows.windows.get().find(window => window.getEditorGroup(groupId));
		const host = popup && this.hosts.getHostOfWindow(popup.windowId);
		if (popup && host?.kind !== 'chatWindow') return undefined;
		const destination = popup && (groupId === undefined ? popup.mainPart.activeGroup : popup.getEditorGroup(groupId));
		if (!popup && !this.contextKeys.contextMatchesRules(sessionFileSearchWhen)) return undefined;
		const code = !popup && this.contextKeys.contextMatchesRules(codeFiles);
		const selection = (host ?? (code ? this.sessions.codeHost : this.sessions.compactPane)).selection;
		const selectionKey = (current: SessionsViewSelection | undefined) => current && referenceKey(referenceForSelection(current));
		const initial = selection.get();
		const key = selectionKey(initial);
		const folders = this.searchFolders(initial, code);
		const projectedWorkspace = code && initial?.kind !== 'session' ? this.workspace.getWorkspace() : undefined;
		const revision = this.sessions.navigationRevision;
		const { extUri } = this.uriIdentity;
		const isCurrent = (): boolean => {
			if (this.isDisposed) return false;
			if (popup) {
				if (!destination || windows.getWindow(popup.windowId) !== popup || popup.getEditorGroup(destination.id) !== destination) return false;
			} else if (this.sessions.navigationRevision !== revision || this.contextKeys.contextMatchesRules(codeFiles) !== code
				|| !this.contextKeys.contextMatchesRules(sessionFileSearchWhen)
				|| (projectedWorkspace && projectedWorkspace !== this.workspace.getWorkspace())) return false;
			const current = selection.get();
			const next = this.searchFolders(current, code);
			return selectionKey(current) === key && next.length === folders.length && folders.every(({ folder }, index) => extUri.isEqual(folder, next[index].folder));
		};
		this.active.clear();
		let picker: IQuickPick<IQuickPickItem> | undefined;
		const providerOptions: AnythingQuickAccessProviderRunOptions = {
			fileSearchFolders: folders,
			handleAccept: item => {
				if (!isCurrent() || !('resource' in item) || !URI.isUri(item.resource)) return;
				const resource = item.resource;
				if (!folders.some(({ folder }) => extUri.isEqualOrParent(resource, folder))) return;
				picker?.hide();
				if (!isCurrent()) return;
				const opening = destination ? destination.openEditor({ resource }, { pinned: true })
					: this.entries.openSessionWorkspaceFile(resource, groupId, isCurrent);
				void opening.catch(error => this.notifications.error(error));
			},
		};
		this.quickInput.quickAccess.show(value, {
			anchor,
			anchorPosition: anchor ? 'overlay' : undefined,
			pickerOptions: anchor ? { presentation: 'attached' } : undefined,
			placeholder: searchLabel(),
			enabledProviderPrefixes: [''],
			providerOptions,
		});
		const input = this.quickInput.currentQuickInput;
		if (input?.type !== QuickInputType.QuickPick) return undefined;
		const openedPicker = input as IQuickPick<IQuickPickItem>;
		picker = openedPicker;
		const lifetime = new DisposableStore();
		this.active.value = lifetime;
		const closeWhenStale = () => { if (!isCurrent()) openedPicker.hide(); };
		lifetime.add(Event.once(openedPicker.onDidHide)(() => this.active.clear()));
		lifetime.add(this.sessions.onDidChange(closeWhenStale));
		lifetime.add(this.workspace.onDidChangeWorkspace(closeWhenStale));
		lifetime.add(this.workspace.onDidChangeWorkspaceFolders(closeWhenStale));
		const modeContextKeys = sessionFileSearchWhen?.keys();
		lifetime.add(this.contextKeys.onDidChangeContext(event => { if (modeContextKeys && event.affectsSome(modeContextKeys)) closeWhenStale(); }));
		if (popup) lifetime.add(autorun(reader => { windows.windows.read(reader); selection.read(reader); closeWhenStale(); }));
		else if (!code) lifetime.add(autorun(reader => { this.sessions.chatSelection.read(reader); this.sessions.compactPane.selection.read(reader); closeWhenStale(); }));
		lifetime.add(toDisposable(() => openedPicker.hide()));
		return openedPicker;
	}

	private searchFolders(selection: SessionsViewSelection | undefined, code: boolean): readonly FileSearchFolder[] {
		if (selection?.kind === 'session') {
			const { session, threadId } = selection.active;
			const workspace = chatExecutionWorkspace(session, session.getChat(threadId));
			return sessionFileWorkspaces(session, workspace).map(directory => ({
				folder: sessionWorkspaceUri(directory),
				sessionDirectory: { type: 'session', sessionId: session.sessionId, path: directory.root },
			}));
		}
		if (!code) return [];
		const folders = this.workspace.getWorkspace().folders.map(folder => ({ folder: folder.uri }));
		const workspace = selection?.session.workspace;
		if (!workspace || workspace.type === 'current') return folders;
		const targets = workspace.type === 'multiple' ? workspace.folders.map(folder => folder.target) : [workspace];
		const selectedFolders = targets.map(target => buildAgentHostSessionWorkspace(target)).flatMap(directory => directory ? [sessionWorkspaceUri(directory)] : []);
		return folders.filter(({ folder }) => selectedFolders.some(selected => this.uriIdentity.extUri.isEqual(selected, folder)));
	}
}

/** Mounts the inline search field and aligns its active picker. */
export class EmptyFileEditorSearch extends Disposable {
	private readonly input: InputBox;
	private picker: IQuickPick<IQuickPickItem> | undefined;

	constructor(
		container: HTMLElement,
		groupId: () => number | undefined,
		@ISessionFileSearchService search: ISessionFileSearchService,
	) {
		super();
		const label = searchLabel();
		const input = this.input = this._register(new InputBox(container, { presentation: 'search', ariaLabel: label, type: 'text' }));
		const field = input.inputElement;
		const showInline = () => {
			if (this.isDisposed || this.picker || !input.hasFocus() || !input.value.trim()) return;
			const value = field.value;
			const selection = { start: field.selectionStart ?? value.length, end: field.selectionEnd ?? value.length };
			const picker = search.show({ groupId: groupId(), anchor: input.element, value });
			if (picker) this.attachPicker(picker, selection);
		};
		this._register(addDisposableListener(field, 'focus', showInline));
		this._register(addDisposableListener(field, 'input', event => {
			if (!(event as InputEvent).isComposing) showInline();
		}));
		// Keep native input method composition on the original field until it commits.
		this._register(addDisposableListener(field, 'compositionend', () => queueMicrotask(showInline)));
	}

	private attachPicker(picker: IQuickPick<IQuickPickItem>, selection: { start: number; end: number; }): void {
		this.picker = picker;
		Event.once(picker.onDidHide)(() => { this.picker = undefined; });
		picker.valueSelection = selection;
		this.input.element.classList.add('has-inline-results');
		picker.onDidChangeValue(query => {
			if (!query.trim()) picker.hide();
		});
		Event.once(picker.onWillHide)(({ reason }) => {
			// Reveal the anchor before Quick Input restores focus to it.
			this.input.element.classList.remove('has-inline-results');
			this.input.value = reason === QuickInputHideReason.Blur ? picker.value : '';
		});
	}

	focus(): void { this.input.focus(); }
	clear(): void {
		this.picker?.hide();
		this.input.value = '';
	}

	protected override disposeCore(): void {
		this.clear();
		super.disposeCore();
	}
}
