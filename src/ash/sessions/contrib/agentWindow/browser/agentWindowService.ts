import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { discardUntitledArtifact, isUntitledArtifact, onDidResolveUntitledArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { OpenChatDebugCommandId } from '../../../../workbench/contrib/chat/common/chatDebug.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { EditorInputSerializers } from '../../../../workbench/services/editor/common/editorInputSerializer.js';
import { restoreArtifactEntry } from '../../../common/artifactEditors.js';
import { getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../workbench/common/views.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, type IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { IEditorService, type EditorOpenTarget } from '../../../../workbench/services/editor/common/editorService.js';
import { ILifecycleService, StartupKind } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { IPaneCompositePartService } from '../../../../workbench/services/panecomposite/browser/panecomposite.js';
import type { PaneCompositePartService } from '../../../../workbench/browser/parts/paneCompositePartService.js';
import type { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import { AGENT_WINDOW_MODE_STORAGE_KEY, agentWindowStateKey, pointerNavigation, IAgentWindowService, type IConversationWorkingSet, type IAgentWindowEntry, type IAgentWindowEntryOpenOptions, type IAgentWindowSidebarFile, type IAgentWindowSidebarFileOpenOptions, type AgentWindowMode } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { CODE_NAVIGATION_CONTAINER_ID, SESSIONS_NAVIGATION_CONTAINER_ID } from '../../sessions/browser/views/sessionsView.js';
import { ChatConversationPageContext, ChatNavigationSelectedContext, CodeConversationPageContext, SessionsEditorPageHasConversationContext, SessionsEntryDetailsContext, AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ISessionEditorWorkingSetService, isConversationWorkingSet } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { refreshDockedEditors, registerHideEditorToolAction, showDocumentEditor } from '../../../browser/parts/editorPartActions.js';
import type { IEditorGroupView } from '../../../../workbench/browser/parts/editor/editor.js';
import { registerFilesEditorActions } from '../../files/browser/filesEditorActions.js';
import { retargetSessionChangesEditors } from '../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { referenceForSelection, referenceKey } from '../../../../workbench/services/sessions/browser/visibleSessions.js';
import { registerEditorTabActions } from '../../editor/browser/addTabActions.js';
import { registerChangesEditorTitleActions } from '../../changes/browser/changesActions.js';
import { registerSessionsModalEditorActions } from '../../editor/browser/editor.contribution.js';
import { EmptyFileEditorInput } from '../../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { isSessionTerminal, registerSessionsTerminalTitleActions } from '../../terminal/browser/sessionsTerminalContribution.js';
import { ISessionsConversationService } from '../../../../workbench/services/sessions/common/sessionsConversation.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ASH_CHAT_SOURCE, CHAT_WORKSPACE_ENTRY_REQUEST, SHOW_ASH_CHAT_COMMAND, SHOW_CHAT_WORKSPACE_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { parseEditorWorkingSet, type EditorWorkingSet } from '../../../../workbench/services/editor/common/editorWorkingSet.js';

export const documentEntry: IAgentWindowEntry = {
	id: 'code', activityContext: CodeConversationPageContext.key, content: 'documents',
	sidebarContainerId: CODE_NAVIGATION_CONTAINER_ID, restoreCommand: 'sessions.open.code',
};

interface EntryVisibility {
	readonly details: boolean;
	readonly documents: boolean;
}

type ActiveEntry = IAgentWindowEntry & {
	/** Committed working-set identity for this conversation. */
	readonly conversation?: IConversationWorkingSet;
	readonly chatActivityContext?: string;
	readonly sessionActivityContext?: string;
	readonly sidebarOwner?: IAgentWindowEntry;
	readonly sidebarFile?: IAgentWindowSidebarFile;
};

function isChatConversationEntry(entry: IAgentWindowEntry | undefined): boolean {
	return entry?.content === 'conversation' && entry.agentWindowMode !== 'code'
		&& (entry.id === 'chat' || entry.chatSource !== undefined);
}

function captureCoveringFocus(container: HTMLElement): () => boolean {
	const document = container.ownerDocument;
	const active = getActiveElement(document);
	if (!isHTMLElement(active) || !container.contains(active)) return () => false;
	const action = active.closest<HTMLElement>('[data-action-id]');
	const actionId = action?.dataset.actionId;
	const scope = action?.closest<HTMLElement>('[data-part]') ?? container;
	return () => {
		const focus = (target: HTMLElement | undefined): boolean => {
			if (!target?.isConnected || !target.getClientRects().length) return false;
			target.focus({ preventScroll: true });
			return getActiveElement(document) === target;
		};
		if (focus(active)) return true;
		// Context-dependent toolbars can replace the original node when Parts change visibility.
		if (!actionId) return false;
		const controls = 'button:not(:disabled), [tabindex="0"]';
		for (const item of scope.querySelectorAll<HTMLElement>('[data-action-id]')) {
			if (item.dataset.actionId === actionId && focus(item.matches(controls) ? item : item.querySelector<HTMLElement>(controls) ?? undefined)) return true;
		}
		return false;
	};
}

const visibilityKey = 'sessions.layout.entryVisibility';
const activeEntryKey = 'sessions.layout.activeEntry';
const activeEntryModeKey = 'sessions.layout.activeEntryMode';
const artifactEditorsKey = 'sessions.artifacts.editors';

/** Selects and restores product content in one Agents window. */
export class AgentWindowService extends Disposable implements IAgentWindowService {
	private readonly activeEntry = observableValue<(ActiveEntry & { readonly agentWindowMode: AgentWindowMode; }) | undefined>(this, undefined);
	private readonly agentWindowMode = derived(reader => this.activeEntry.read(reader)?.agentWindowMode ?? this.initialMode ?? 'chat');
	private readonly documentContent = derived(reader => !this.customViews.activeCustomView.read(reader) && this.activeEntry.read(reader)?.content === 'documents');
	private readonly chatConversation = derived(reader =>
		!this.customViews.activeCustomView.read(reader) && isChatConversationEntry(this.activeEntry.read(reader)));
	private readonly visibility = new Map<string, EntryVisibility>();
	private readonly sidebarsByWindowMode = new Map<AgentWindowMode, string>();
	private entrySidebarId: string | undefined;
	private appliedCustomViewSidebarId: string | undefined;
	private artifactsRestored = false;
	private readonly editorEntries = new Map<string, ActiveEntry>();
	public readonly conversationBrowserContext = derived(reader => {
		const entry = this.activeEntry.read(reader);
		return entry?.content === 'conversation' && entry.chatSource ? entry.conversation : undefined;
	});
	private readonly conversationSidebarFiles = new WeakMap<IResourceEditorInput, IAgentWindowSidebarFile & { readonly restoreFocus: () => void; }>();
	private readonly sidebarFileAssociationChanged = this._register(new Emitter<void>());
	public readonly activeSidebarFile = derived(reader => {
		const entry = this.activeEntry.read(reader);
		if (this.customViews.activeCustomView.read(reader)) return undefined;
		this.editorPresentationChanged.read(reader);
		const input = this.editors.activeEditor;
		const groupId = this.editor.activeGroup.id;
		if (!input || this.editor.isModalEditorVisible || !this.layout.isPartVisible('editor') || !this.editor.isGroupVisible(groupId)) {
			return undefined;
		}
		if (entry?.content === 'editor' && groupId === this.pageGroupId) {
			const file = this.editorEntries.get(extUri.getComparisonKey(input.resource))?.sidebarFile;
			return file?.sidebarContainerId === entry.sidebarContainerId ? file : undefined;
		}
		return this.activeSidebarFileEditor && this.conversationSidebarFiles.get(input);
	});
	private readonly editorPresentationChanged;
	private readonly activityKeys = new Map<string, IContextKey<boolean>>();
	private readonly pageGroupId: number;
	private navigationQueue = Promise.resolve();
	private modeSwitchQueue = Promise.resolve();
	private customViewOperation = Promise.resolve();
	private isChangingContent = false;
	private get isSessionContent(): boolean { return !this.customViews.activeCustomView.get() && this.activeEntry.get()?.content !== 'editor'; }
	public readonly sessionEditorRestorationEnabled = derived(reader => {
		const entry = this.activeEntry.read(reader);
		return !this.customViews.activeCustomView.read(reader) && entry?.content !== 'editor';
	});
	public get isDocumentContent(): boolean { return this.documentContent.get(); }
	public get newSessionCommand(): string | undefined { return this.customViews.activeCustomView.get() ? undefined : this.activeEntry.get()?.newSessionCommand; }
	private supportsConversationTool(tool: 'browser' | 'files'): boolean {
		const entry = this.activeEntry.get();
		return entry?.content === 'conversation' && (tool === 'browser' ? !!entry.chatSource : entry.agentWindowMode !== 'code');
	}

	private getConversationGroup(tool: 'browser' | 'files') {
		if (!this.supportsConversationTool(tool)) return undefined;
		const parts = this.editor as EditorParts;
		return parts.documentGroups.find(group => parts.toolForGroup(group.id) === tool);
	}

	private conversationTarget(tool: 'files' | 'browser') {
		return this.getConversationGroup(tool) ?? (this.editor as EditorParts).getDocumentGroup(tool);
	}

	private async openChatFiles(): Promise<void> {
		if (!this.chatConversation.get()) return;
		const group = this.conversationTarget('files');
		await this.editors.openEditor(new EmptyFileEditorInput(), { pinned: true }, { groupId: group.id });
	}
	private get hasConversationEditors(): boolean {
		return this.conversationEditors.length > 0 || !!this.getConversationGroup('files')?.inputs.length;
	}
	private get activeSidebarFileEditor(): IResourceEditorInput | undefined {
		const input = this.editors.activeEditor;
		return input && this.conversationSidebarFiles.has(input) && this.getConversationGroup('files')?.id === this.editor.activeGroup.id ? input : undefined;
	}
	public get conversationEditors(): readonly IResourceEditorInput[] { return this.getConversationGroup('browser')?.inputs ?? []; }
	public isEntryToolGroup(id: number): boolean {
		return isConversationWorkingSet(this.workingSets.activeWorkingSetId) && (this.editor as EditorParts).documentGroups.some(group => group.id === id);
	}
	public isActiveEntryToolGroup(id: number): boolean {
		return this.getConversationGroup('browser')?.id === id || this.getConversationGroup('files')?.id === id;
	}
	public isConversationEditor(resource: URI, activeOnly = false): boolean {
		const groups = this.editor.groups.filter(group => activeOnly ? this.isActiveEntryToolGroup(group.id) : this.isEntryToolGroup(group.id));
		return groups.some(group => group.inputs.some(input => extUri.isEqual(input.resource, resource)));
	}

	public isConversationBrowserGroup(groupId: number, activeOnly = false): boolean {
		if (activeOnly) return this.chatConversation.get() && this.getConversationGroup('browser')?.id === groupId;
		return this.isEntryToolGroup(groupId) && (this.editor as EditorParts).toolForGroup(groupId) === 'browser';
	}

	public resolveConversationBrowserTarget(): { readonly groupId: number; } | undefined {
		return this.supportsConversationTool('browser') ? { groupId: this.conversationTarget('browser').id } : undefined;
	}

	public openConversationBrowser(open: (target: EditorOpenTarget) => Promise<void>): Promise<void> {
		return this.openConversationEditor('browser', open);
	}

	public openSessionWorkspaceFile(resource: URI, groupId: number | undefined, isCurrent: () => boolean): Promise<void> {
		const open = (target?: EditorOpenTarget) => this.editors.openEditor({ resource }, { pinned: true }, target);
		if (this.chatConversation.get()) return this.openConversationEditor('files', open, { isCurrent });
		return this.runOperation(async () => {
			if (!this.isDocumentContent || !isCurrent()) return;
			const group = groupId === undefined ? undefined : this.editor.groups.find(group => group.id === groupId);
			if (groupId !== undefined && (!group || !this.editor.isGroupVisible(group.id))) return;
			await open(group && { groupId: group.id });
		});
	}

	public async openSidebarFile(input: IResourceEditorInput, { rowId, sidebarContainerId, signal, restoreFocus }: IAgentWindowSidebarFileOpenOptions): Promise<void> {
		if (sidebarContainerId !== undefined) {
			const owner = this.getSidebarOwner(sidebarContainerId);
			if (!owner) return;
			await this.applyEntry({
				...owner, sidebarOwner: owner, editorInput: input, showEditorTabs: true,
				sidebarFile: { rowId, sidebarContainerId },
			}, undefined, undefined, () => !signal.aborted && this.getSidebarOwner(sidebarContainerId) === owner);
			return;
		}
		const entry = this.activeEntry.get();
		if (signal.aborted || !entry || entry.agentWindowMode === 'code') return;
		if (entry.content !== 'conversation' || this.customViews.activeCustomView.get()) {
			await this.open('chat');
		}
		signal.throwIfAborted();
		await this.openConversationEditor('files', async target => {
			await this.editors.openEditor(input, { pinned: true }, target);
			if (signal.aborted || this.isDisposed) return;
			const opened = this.getConversationGroup('files')?.inputs.find(candidate => extUri.isEqual(candidate.resource, input.resource));
			if (opened) {
				this.conversationSidebarFiles.set(opened, { rowId, restoreFocus });
				this.sidebarFileAssociationChanged.fire();
			}
		}, { signal, fileOnly: true });
	}

	public async openSidebarConversation(entry: IAgentWindowEntry, sidebarContainerId: string, signal: AbortSignal): Promise<boolean> {
		const owner = this.getSidebarOwner(sidebarContainerId);
		if (entry.content !== 'conversation' || !owner) return false;
		const id = JSON.stringify([owner.id, entry.id]);
		await this.applyEntry({
			...entry, id, sidebarOwner: owner, sidebarContainerId, activityContext: owner.activityContext,
			chatActivityContext: entry.activityContext, restoreCommand: owner.restoreCommand,
			newSessionCommand: owner.newSessionCommand,
		}, undefined, undefined, () => !signal.aborted && this.getSidebarOwner(sidebarContainerId) === owner);
		return !this.isDisposed && !signal.aborted && !this.customViews.activeCustomView.get() && this.activeEntry.get()?.id === id;
	}

	private getSidebarOwner(sidebarContainerId: string): IAgentWindowEntry | undefined {
		if (this.customViews.activeCustomView.get()) return undefined;
		const entry = this.activeEntry.get();
		const owner = entry?.sidebarOwner ?? entry;
		return owner?.content === 'editor' && owner.sidebarContainerId === sidebarContainerId ? owner : undefined;
	}

	private openConversationEditor(
		tool: 'browser' | 'files',
		open: (target: EditorOpenTarget) => Promise<void>,
		{ signal, isCurrent, fileOnly }: { signal?: AbortSignal; isCurrent?: () => boolean; fileOnly?: boolean; } = {},
	): Promise<void> {
		const source = this.activeEntry.get();
		return this.runOperation(async () => {
			if (!this.supportsConversationTool(tool) || signal?.aborted || this.activeEntry.get() !== source || this.customViews.activeCustomView.get() || isCurrent?.() === false) return;
			this.isChangingContent = true;
			try {
				const group = this.conversationTarget(tool);
				await open({ groupId: group.id });
				if (!this.isDisposed && !signal?.aborted && group.inputs.length && !this.customViews.activeCustomView.get()) {
					this.layout.updateParts(() => {
						this.layout.showPart('editor');
						if (tool === 'files') this.layout.setPartAvailable('sessions', !fileOnly);
					});
					this.editors.focusActiveEditor();
				}
			} finally { this.isChangingContent = false; }
		});
	}

	constructor(
		private readonly initialMode: AgentWindowMode | undefined,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IEditorPart private readonly editor: IEditorPart,
		@IEditorService private readonly editors: IEditorService,
		@IViewsService private readonly views: IViewsService,
		@IPaneCompositePartService private readonly panes: PaneCompositePartService,
		@IViewDescriptorService private readonly viewDescriptors: IViewDescriptorService,
		@ILayoutService private readonly layout: IAgentWorkbenchLayoutService,
		@IStorageService private readonly storage: IStorageService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@ICommandService private readonly commands: ICommandService,
		@INotificationService private readonly notifications: INotificationService,
		@ILifecycleService private readonly lifecycle: ILifecycleService,
		@ISessionsConversationService private readonly conversation: ISessionsConversationService,
		@ICustomViewService private readonly customViews: ICustomViewService,
		@ISessionsService private readonly sessions: ISessionsService,
		@IConfigurationService configuration: IConfigurationService,
		@ISessionEditorWorkingSetService private readonly workingSets: ISessionEditorWorkingSetService,
	) {
		super();
		this.pageGroupId = (editor as EditorParts).pageGroupId;
		this.editorPresentationChanged = observableSignalFromEvent(this, Event.any(
			editor.onDidChangeEditors,
			layout.onDidChangePartVisibility,
			this.sidebarFileAssociationChanged.event,
		));
		const savedVisibility = storage.get(visibilityKey, StorageScope.PROFILE);
		const previousVisibility = [
			storage.get('sessions.layout.modeState', StorageScope.PROFILE),
			storage.get(agentWindowStateKey(visibilityKey, 'chat'), StorageScope.PROFILE),
			storage.get(agentWindowStateKey(visibilityKey, 'code'), StorageScope.PROFILE),
		];
		for (const raw of savedVisibility === undefined ? previousVisibility : [savedVisibility]) {
			if (raw === undefined) continue;
			const value: unknown = JSON.parse(raw);
			if (!isRecord(value)) {
				throw new TypeError(localize('sessions.layout.invalidState', 'Saved session editor layout is invalid.'));
			}
			for (const [id, state] of Object.entries(value)) {
				if (!isRecord(state) || typeof state.details !== 'boolean' || typeof state.documents !== 'boolean') {
					throw new TypeError(localize('sessions.layout.invalidState', 'Saved session editor layout is invalid.'));
				}
				this.visibility.set(id, { details: state.details, documents: state.documents });
			}
		}
		const legacyVisibility = storage.get('sessions.singlePane.sidePaneVisibility', StorageScope.WORKSPACE);
		if (legacyVisibility !== undefined) {
			const value: unknown = JSON.parse(legacyVisibility);
			if (!isRecord(value) || typeof value.editor !== 'boolean' || typeof value.details !== 'boolean') {
				throw new TypeError(localize('sessions.layout.invalidState', 'Saved session editor layout is invalid.'));
			}
			if (!this.visibility.has(documentEntry.id)) {
				this.visibility.set(documentEntry.id, { details: value.details, documents: value.editor });
			}
			storage.store(visibilityKey, JSON.stringify(Object.fromEntries(this.visibility)), StorageScope.PROFILE, StorageTarget.MACHINE);
			storage.remove('sessions.singlePane.sidePaneVisibility', StorageScope.WORKSPACE);
		}
		const editorParts = editor as EditorParts;
		this.workingSets.start({
			conversation: derived(reader => {
				const entry = this.activeEntry.read(reader);
				if (!entry || !isChatConversationEntry(entry)) return undefined;
				return entry.conversation;
			}),
			restoreEnabled: this.sessionEditorRestorationEnabled,
			isSessionScopedEditor: isSessionTerminal,
			canCapture: () => !this.isChangingContent && (!this.isSessionContent || this.isDocumentContent || this.chatConversation.get()),
			isDocumentEntry: () => this.isDocumentContent,
			onRestored: signal => this.reconcileDocumentTools(editorParts, signal),
			onEmptyDraftReleased: id => this.sessions.discardUnusedDraft(id),
		});
		this._register(editorParts.setGroupScope(
			id => editorParts.documentGroups.some(group => group.id === id),
			() => this.isDocumentContent,
		));
		this._register(editors.onDidVisibleEditorsChange(() => {
			if (!this.isSessionContent && !this.workingSets.isRestoringEditors && !this.isChangingContent) {
				layout.showPart('editor');
			}
		}));
		const codeEditor = SessionsCodeEditorContext.bindTo(this.contextKeys);
		const chatConversation = ChatConversationPageContext.bindTo(this.contextKeys);
		const editorPageHasConversation = SessionsEditorPageHasConversationContext.bindTo(this.contextKeys);
		this._register(toDisposable(() => {
			codeEditor.reset();
			chatConversation.reset();
			editorPageHasConversation.reset();
		}));
		this._register(autorun(reader => {
			const code = this.documentContent.read(reader);
			const chat = this.chatConversation.read(reader);
			const entry = this.activeEntry.read(reader);
			const customView = this.customViews.activeCustomView.read(reader);
			this.contextKeys.bufferChangeEvents(() => {
				codeEditor.set(code);
				chatConversation.set(chat);
				editorPageHasConversation.set(!customView && entry?.content === 'editor' && entry.sessionsVisibility !== undefined);
			});
		}));
		const runOperation = (operation: () => Promise<void>) => this.runOperation(operation);
		const runCode = (operation: () => Promise<void>): Promise<void> | false => this.isDocumentContent && runOperation(async () => {
			if (this.isDocumentContent) await operation();
		});
		const showEditor = () => showDocumentEditor(editorParts, layout, () => this.reconcileDocumentTools(editorParts));
		this._register(editorParts.bindWindowEditorReturn(async () => {
			if (!this.isDocumentContent) await this.openEntry(documentEntry);
			await this.workingSets.whenSettled();
		}));
		this._register(registerEditorTabActions(editorParts, layout, contextKeys, this.documentContent, runOperation, () => this.openChatFiles(), runCode));
		this._register(registerChangesEditorTitleActions(editor, this.instantiation.get(IActionViewItemService)));
		this._register(registerSessionsTerminalTitleActions(editor, contextKeys, configuration));
		this._register(registerSessionsModalEditorActions(editorParts, () => this.isDocumentContent));
		this._register(registerHideEditorToolAction(editorParts, layout, contextKeys, this.documentContent, runOperation));
		this._register(registerFilesEditorActions(editorParts, layout, contextKeys, configuration, this.documentContent, runCode, showEditor));
		this._register(layout.onDidChangePartVisibility(({ partId }) => {
			if (partId !== 'auxiliarybar') return;
			const entry = this.activeEntry.get();
			// A toolbar toggle can be followed by a reload before the next navigation or periodic save.
			if (entry?.detailsContainerId && this.visibility.get(entry.id)?.details !== layout.isPartRequested(partId)) {
				this.saveVisibility();
			}
		}));
		this._register(storage.onWillSaveState(() => this.saveVisibility()));
		this._register(lifecycle.onWillShutdown(event => event.join(this.navigationQueue.then(() => this.saveVisibility()), 'Sessions entry layout')));
		this._register(lifecycle.onDidShutdown(() => this.dispose()));
		const revealActiveEditor = (explicit = false): void => {
			if (this.customViews.activeCustomView.get()) { return; }
			if (editor.isModalEditorVisible || this.isChangingContent || this.workingSets.isRestoringEditors || !editors.activeEditor) { return; }
			if (!(editor as EditorParts).mainWindowGroups.some(group => group.id === editor.activeGroup.id)) return;
			if (this.isEntryToolGroup(editor.activeGroup.id)) {
				if (explicit && this.isActiveEntryToolGroup(editor.activeGroup.id)) this.layout.showPart('editor');
				return;
			}
			const inPageGroup = editorParts.isProductGroup(editor.activeGroup.id);
			if (inPageGroup && !editor.isGroupVisible(editor.activeGroup.id)) { return; }
			const pageEntry = inPageGroup ? this.editorEntries.get(extUri.getComparisonKey(editors.activeEditor.resource)) : undefined;
			if (editor.activeGroup === editorParts.artifactsGroup) {
				const input = editors.activeEditor;
				const active = this.activeEntry.get();
				if (active?.editorTool === 'artifacts' && active.editorInput && extUri.isEqual(active.editorInput.resource, input.resource)) return;
				// A backup or a returned editor can arrive without a preceding entry command.
				const activate = (entry: IAgentWindowEntry | undefined) => {
					if (!entry || this.isDisposed) return;
					void this.applyEntry(entry, undefined, { preserveFocus: true, fromTab: true },
						() => editor.activeGroup === editorParts.artifactsGroup && editors.activeEditor === input && editor.isGroupVisible(editor.activeGroup.id))
						.catch(() => { /* runOperation reports the failure. */ });
				};
				if (pageEntry) activate(pageEntry);
				else void restoreArtifactEntry(this.instantiation, input)?.then(activate, error => {
					if (!this.isDisposed) notifications.error(String(error));
				});
				return;
			}
			const current = this.activeEntry.get();
			const entry = pageEntry ?? (current?.content === 'documents' ? current : documentEntry);
			if (entry.id !== this.activeEntry.get()?.id) {
				void this.openEntry(entry).then(async () => {
					if (explicit && !this.isDisposed) await runCode(showEditor);
				}).catch(error => { if (!this.isDisposed) { notifications.error(String(error)); } });
			} else if (entry.content === 'documents' && explicit) {
				void this.runOperation(async () => { if (this.isDocumentContent) await showEditor(); }).catch(error => { if (!this.isDisposed) { notifications.error(String(error)); } });
			} else if (inPageGroup && entry.content === 'editor') {
				editor.activeGroup.setTitleVisible(entry.showEditorTabs !== false);
			}
		};
		this._register((editor as EditorParts).onDidRevealActiveEditor(() => revealActiveEditor(true)));
		this._register(onDidResolveUntitledArtifact(event => {
			if (event.storage === this.storage && event.saved) this.saveArtifactEditors(editorParts);
		}));
		this._register(editor.onDidChangeEditors(event => {
			if (event.kind === 'groupChanged' && event.groupId === editorParts.artifactsGroup.id && this.artifactsRestored
				&& (event.event.kind === 'editorClosed' || event.event.kind === 'editorMoved')) {
				this.saveArtifactEditors(editorParts);
			}
			if (event.kind === 'groupChanged' && event.event.kind === 'editorClosed') {
				const { input, isActive } = event.event.editor;
				if (event.event.reason !== 'move' && isUntitledArtifact(this.storage, input.resource)) queueMicrotask(() => {
					if (!editor.groups.some(group => group.inputs.some(item => extUri.isEqual(item.resource, input.resource)))) {
						discardUntitledArtifact(this.storage, input.resource);
					}
				});
				const movedArtifact = event.groupId === editorParts.artifactsGroup.id && event.event.reason === 'move';
				if (editorParts.isProductGroup(event.groupId) && (event.event.reason === 'close' || movedArtifact)
					&& !editor.groups.find(group => group.id === event.groupId)?.inputs.some(candidate => extUri.isEqual(candidate.resource, input.resource))) {
					this.editorEntries.delete(extUri.getComparisonKey(input.resource));
					const entry = this.activeEntry.get();
					if (event.groupId === editorParts.artifactsGroup.id && !editorParts.artifactsGroup.inputs.length
						&& entry?.editorTool === 'artifacts' && !this.isChangingContent && !this.lifecycle.willShutdown) {
						const destination = !movedArtifact && entry.sessionActivityContext ? this.chatEntryCommand : 'sessions.show.artifacts';
						void this.commands.executeCommand(destination, movedArtifact ? pointerNavigation : undefined);
					}
				}
				const restore = this.conversationSidebarFiles.get(input)?.restoreFocus;
				this.conversationSidebarFiles.delete(input);
				const conversationTool = this.isActiveEntryToolGroup(event.groupId);
				if (conversationTool) {
					if (editor.isGroupVisible(event.groupId) && !editor.groups.find(group => group.id === event.groupId)?.inputs.length) {
						editor.setGroupVisible(event.groupId, false);
					}
					if (restore && !this.getConversationGroup('files')?.inputs.length) {
						this.layout.setPartAvailable('sessions', true);
					}
					if (restore && isActive && event.event.reason === 'close') {
						const entry = this.activeEntry.get();
						// The group may focus its next tab while completing the close event.
						queueMicrotask(() => {
							if (!this.isDisposed && this.activeEntry.get() === entry && !this.customViews.activeCustomView.get()) restore();
						});
					}
				}
				if (!this.workingSets.isRestoringEditors && (conversationTool || (this.isDocumentContent && !this.isChangingContent))) {
					const groups = editorParts.documentGroups;
					const closed = groups.find(group => group.id === event.groupId);
					if (closed && !groups.some(group => group.inputs.length && editor.isGroupVisible(group.id))) {
						const { activeElement, body } = closed.domNode.ownerDocument;
						this.layout.hidePart('editor');
						if (!this.isChangingContent && isActive && event.event.reason === 'close' && activeElement === body) this.layout.focus();
					}
				}
			}
			const activeGroup = editor.activeGroup.id;
			const activeTabChanged = event.kind === 'groupChanged' && event.groupId === activeGroup && event.event.kind === 'activeEditorChanged';
			// A second click can arrive while the preceding tab is still resolving its bound Chat.
			if (activeTabChanged && this.isChangingContent && editor.activeGroup === editorParts.artifactsGroup) {
				const input = editors.activeEditor;
				void this.navigationQueue.then(() => {
					if (!this.isDisposed && editor.activeGroup === editorParts.artifactsGroup && editors.activeEditor === input) revealActiveEditor();
				});
				return;
			}
			// Retained Code groups can change while hidden in Chat. Only an explicit reveal may navigate to a hidden group.
			if ((event.kind === 'activeGroupChanged' || activeTabChanged) && editor.isGroupVisible(activeGroup)) { revealActiveEditor(activeTabChanged); }
		}));
		this._register(toDisposable(() => {
			for (const key of this.activityKeys.values()) { key.reset(); }
		}));
		const agentWindowModeContext = AgentWindowModeContext.bindTo(this.contextKeys);
		this._register(toDisposable(() => agentWindowModeContext.reset()));
		this._register(autorun(reader => agentWindowModeContext.set(this.agentWindowMode.read(reader))));
		this._register(autorun(reader => {
			const opening = this.customViews.activeCustomViewOpen.read(reader);
			const entryCommand = opening?.descriptor.entryCommand;
			if (entryCommand && opening.source !== 'restore') {
				void this.commands.executeCommand(entryCommand, 'restore').catch(error => {
					if (!this.isDisposed) this.notifications.error(String(error));
				});
			}
		}));
		let showingCoveringEditor = false;
		let covered: {
			readonly sidebarId: string | undefined;
			readonly restoreFocus: () => boolean;
			readonly closeEditor: () => Promise<void>;
		} | undefined;
		this._register(autorun(reader => {
			const opening = this.customViews.activeCustomViewOpen.read(reader);
			const descriptor = opening?.descriptor;
			const editorInput = descriptor?.editorInput;
			if (showingCoveringEditor || editorInput) {
				showingCoveringEditor = !!editorInput;
				const restoreFocus = captureCoveringFocus(this.layout.mainContainer);
				this.customViewOperation = this.runOperation(async () => {
					if (opening !== this.customViews.activeCustomViewOpen.get()) return;
					const previous = covered;
					this.isChangingContent = true;
					try {
						await previous?.closeEditor();
						covered = undefined;
						if (this.isDisposed) return;
						this.appliedCustomViewSidebarId = descriptor?.sidebarContainerId;
						if (editorInput) {
							const sidebarId = previous ? previous.sidebarId
								: this.views.getVisibleViewContainer(ViewContainerLocation.Sidebar)?.id ?? this.entrySidebarId;
							const editor = await (this.editor as EditorParts).openCoveringPage(
								editorInput, () => this.activeEntry.get()?.showEditorTabs !== false,
							);
							covered = { sidebarId, restoreFocus: previous?.restoreFocus ?? restoreFocus, closeEditor: editor.close };
							await this.panes.openPaneComposite(descriptor.sidebarContainerId, ViewContainerLocation.Sidebar, false, { reveal: false });
							if (!opening?.preserveFocus && opening === this.customViews.activeCustomViewOpen.get()) editor.pane.focus();
						} else {
							const sidebarId = descriptor?.sidebarContainerId ?? previous?.sidebarId ?? this.entrySidebarId;
							await this.panes.openPaneComposite(sidebarId, ViewContainerLocation.Sidebar, false, { reveal: false });
							if (!opening && !this.customViews.activeCustomViewOpen.get() && previous && !previous.restoreFocus()) {
								this.layout.focus();
							}
						}
					} catch (error) {
						if (editorInput && opening === this.customViews.activeCustomViewOpen.get()) this.customViews.hideCustomView();
						throw error;
					} finally {
						this.isChangingContent = false;
					}
				});
				return;
			}
			if (descriptor?.sidebarContainerId === this.appliedCustomViewSidebarId) { return; }
			// Closing a Custom View can leave the underlying entry selected without opening it again.
			void this.runOperation(async () => {
				const sidebarVisible = this.layout.isPartRequested('sidebar');
				await this.openEntrySidebar(false);
				if (!this.isDisposed) { this.setVisible('sidebar', sidebarVisible); }
			}).catch(() => { /* runOperation reports the failure. */ });
		}));
		const chatNavigationSelected = ChatNavigationSelectedContext.bindTo(this.contextKeys);
		const entryDetails = SessionsEntryDetailsContext.bindTo(this.contextKeys);
		this._register(toDisposable(() => {
			chatNavigationSelected.reset();
			entryDetails.reset();
		}));
		this._register(autorun(reader => {
			if (this.customViews.activeCustomView.read(reader)?.editorInput) return;
			const entry = this.activeEntry.read(reader);
			const selection = entry?.browserContext?.read(reader);
			const context = selection?.id;
			const key = entry && context ? JSON.stringify([entry.id, context]) : entry?.id;
			if (entry?.chatSource && (key !== entry.conversation?.id
				|| (entry.content === 'conversation' && selection && selection.detailsContainerId !== entry.detailsContainerId))) {
				// A standalone sidebar file owns the foreground until its chat is revealed.
				if (this.activeSidebarFileEditor && !this.layout.isPartAvailable('sessions')) return;
				void this.applyEntry(entry, undefined, { source: 'restore' }, () => this.activeEntry.get() === entry)
					.catch(error => { if (!this.isDisposed) this.notifications.error(String(error)); });
			}
		}));
		let activeActivities = new Set<string>();
		this._register(autorun(reader => {
			const entry = this.activeEntry.read(reader);
			const covered = this.customViews.activeCustomView.read(reader) !== undefined;
			// A conversation opened inside a product sidebar keeps that product entry selected.
			const showingChat = !entry?.sidebarOwner && (entry?.sessionActivityContext ? !covered : this.chatConversation.read(reader));
			this.contextKeys.bufferChangeEvents(() => {
				const activities = new Set(entry ? [entry.sessionActivityContext ?? entry.activityContext] : []);
				if (entry?.chatActivityContext) activities.add(entry.chatActivityContext);
				for (const id of activeActivities) {
					if (!activities.has(id)) this.activityKeys.get(id)?.reset();
				}
				for (const id of activities) {
					let key = this.activityKeys.get(id);
					if (!key) { key = this.contextKeys.createKey(id, false); this.activityKeys.set(id, key); }
					key.set(!covered);
				}
				activeActivities = activities;
				chatNavigationSelected.set(showingChat);
				entryDetails.set(covered ? undefined : entry?.detailsContainerId);
			});
		}));
	}

	public runForCurrentEntry(operation: () => Promise<void>): Promise<void> {
		const entry = this.activeEntry.get();
		return this.runOperation(async () => {
			if (this.activeEntry.get() === entry) await operation();
		});
	}

	public runOperation(operation: () => Promise<void>): Promise<void> {
		const pending = this.navigationQueue.then(async () => {
			if (this.isDisposed) { return; }
			await operation();
			if (!this.isDisposed) { this.saveVisibility(); }
		});
		this.navigationQueue = pending.catch(error => { if (!this.isDisposed) { this.notifications.error(String(error)); } });
		return pending;
	}

	public whenCustomViewReady(): Promise<void> { return this.customViewOperation; }

	public open(mode: AgentWindowMode): Promise<void> {
		// A contributed Chat source may resolve its selection before asking to compose the page.
		const switching = this.modeSwitchQueue.then(async () => {
			if (this.isDisposed) return;
			// Mode switches follow the visible native thread. Explicit opens and restoration
			// use openEntry with their own target and never inherit a background selection.
			const entry = this.activeEntry.get();
			if (mode === 'code' && entry?.chatSource === ASH_CHAT_SOURCE) {
				const current = this.sessions.compactPane.selection.get();
				if (current?.kind === 'session') {
					const { session, threadId } = current.active;
					return this.sessions.openThread(session.sessionId, threadId, { reveal: 'code' });
				}
			}
			if (mode === 'chat' && entry?.agentWindowMode === 'code' && !entry.chatSource && CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND)) {
				const current = this.sessions.codeHost.selection.get();
				if (current?.kind === 'session' && current.active.session.backendSessionId === undefined) {
					this.sessions.selectChatThread(current.active.session.sessionId, current.active.threadId);
				}
			}
			if (mode === 'chat') await this.commands.executeCommand(this.chatEntryCommand);
			else await this.openEntry(documentEntry);
		});
		this.modeSwitchQueue = switching.catch(() => undefined);
		return switching;
	}

	private get chatEntryCommand(): string {
		return CommandsRegistry.hasCommand(SHOW_CHAT_WORKSPACE_COMMAND) ? SHOW_CHAT_WORKSPACE_COMMAND : 'sessions.open.chat';
	}

	public openEntry(entry: IAgentWindowEntry, initialize?: () => IAgentWindowEntry, options?: IAgentWindowEntryOpenOptions): Promise<void> {
		return this.applyEntry(entry, initialize, options);
	}

	private applyEntry(entry: ActiveEntry, initialize?: () => IAgentWindowEntry, options?: IAgentWindowEntryOpenOptions & { fromTab?: boolean; }, isCurrent?: () => boolean): Promise<void> {
		// A new entry needs the product group after the temporary editor returns it.
		if (!isCurrent && options?.source !== 'restore' && this.customViews.activeCustomView.get()?.editorInput) {
			this.customViews.hideCustomView();
		}
		const operation = this.runOperation(async () => {
			if (isCurrent?.() === false) return;
			const sidebarFile = this.activeSidebarFileEditor !== undefined;
			const leavingSidebarFile = sidebarFile && options?.source !== 'restore';
			// A background browser-context restore must preserve the foreground file's composition.
			const keepingSidebarFile = sidebarFile && options?.source === 'restore'
				&& entry.id === this.activeEntry.get()?.id && this.layout.isPartRequested('editor');
			// A conversation open can reuse the active entry without reapplying its document layout.
			if (!options?.preserveFocus && options?.focus === 'conversation' && !initialize && entry === documentEntry && this.isDocumentContent && !this.activeEntry.get()?.chatSource) {
				if (!this.customViews.activeCustomView.get()) {
					if (leavingSidebarFile) this.layout.hidePart('editor');
					this.layout.focus();
				}
				return;
			}
			const editorParts = this.editor as EditorParts;
			await this.workingSets.captureOutgoingEditors();
			if (this.isDisposed || isCurrent?.() === false) { return; }
			const previousEntry = this.activeEntry.get();
			const inheritsWindowMode = entry.agentWindowMode === 'current';
			const retainedMode = previousEntry?.agentWindowMode ?? this.initialMode
				?? (options?.source === 'restore' ? this.storage.get(AGENT_WINDOW_MODE_STORAGE_KEY, StorageScope.WORKSPACE)
					?? this.storage.get(activeEntryModeKey, StorageScope.WORKSPACE) : undefined);
			if (entry.content !== 'editor' && !entry.chatSource && (entry.conversationKind || !inheritsWindowMode || !previousEntry)) {
				await this.conversation.setConversationKind(entry.conversationKind ?? (entry.content === 'documents' || (inheritsWindowMode && retainedMode === 'code') ? 'code' : 'chat'));
			}
			if (this.isDisposed) { return; }
			this.saveVisibility();
			this.isChangingContent = true;
			try {
				if (entry.editorTool === 'artifacts' && !this.artifactsRestored) {
					await this.restoreArtifactEditors(editorParts, entry);
					if (this.isDisposed) return;
					this.artifactsRestored = true;
				}
				const targetGroup = entry.editorTool === 'artifacts' ? editorParts.artifactsGroup.id : this.pageGroupId;
				if (entry.editorInput && !options?.fromTab) {
					await this.editors.openEditor(entry.editorInput, { pinned: true, preserveFocus: true }, { groupId: targetGroup });
					if (this.isDisposed) return;
					// Initializers read the active pane. Focus the composed entry later.
					this.editor.activateGroup(targetGroup);
				}
				entry = initialize ? initialize() : entry;
				const editorEntry = entry;
				const sessionActivityContext = entry.prepareSession ? await entry.prepareSession() : undefined;
				if (sessionActivityContext === false) {
					entry = { ...entry, sessionsVisibility: 'optional', focus: 'editor' };
				}
				if (this.isDisposed || (!options?.fromTab && isCurrent?.() === false)) return;
				// Keep the editor's entry independent of the Chat source selected when it was opened.
				let chatActivityContext = entry.chatActivityContext;
				if (entry.content === 'editor' && entry.sessionsVisibility && entry.agentWindowMode !== 'code' && (!inheritsWindowMode || retainedMode !== 'code')) {
					const chat = entry.chatSource || entry.conversationKind ? entry : previousEntry?.chatSource ? previousEntry
						: await this.commands.executeCommand<IAgentWindowEntry>(this.chatEntryCommand, CHAT_WORKSPACE_ENTRY_REQUEST);
					if (this.isDisposed) return;
					entry = { ...entry, agentWindowMode: 'chat', sidebarContainerId: entry.sidebarContainerId ?? chat.sidebarContainerId, chatSource: chat.chatSource };
					if (chat.chatSource) chatActivityContext = entry.prepareSession ? undefined : previousEntry?.chatActivityContext ?? chat.activityContext;
					else await this.conversation.setConversationKind(chat.conversationKind ?? 'chat');
				}
				if (this.isDisposed) { return; }
				if (editorEntry.editorInput) { this.editorEntries.set(extUri.getComparisonKey(editorEntry.editorInput.resource), editorEntry); }
				const mode = entry.agentWindowMode === 'current' ? (retainedMode === 'code' ? 'code' : 'chat')
					: entry.agentWindowMode ?? (entry.content === 'documents' ? 'code' : 'chat');
				this.sessions.setChatSource(entry.chatSource);
				const visibleSidebar = this.views.getVisibleViewContainer(ViewContainerLocation.Sidebar)?.id;
				if (previousEntry && visibleSidebar && visibleSidebar !== this.appliedCustomViewSidebarId) {
					// Only Chat and Code supply workspace navigation. A feature sidebar stays scoped to its entry.
					const usesWorkspaceNavigation = (isChatConversationEntry(previousEntry) && !previousEntry.sidebarOwner)
						|| previousEntry.content === 'documents';
					if (usesWorkspaceNavigation || previousEntry.sidebarContainerId === undefined) {
						this.sidebarsByWindowMode.set(previousEntry.agentWindowMode === 'code' ? 'code' : 'chat', visibleSidebar);
					}
				}
				const sameWindowMode = previousEntry && (previousEntry.agentWindowMode ?? 'chat') === mode;
				const defaultNavigation = this.viewDescriptors.getDefaultViewContainer(ViewContainerLocation.Sidebar)?.id;
				this.entrySidebarId = entry.sidebarContainerId
					?? (mode === 'code' ? CODE_NAVIGATION_CONTAINER_ID : undefined)
					?? (sameWindowMode ? this.sidebarsByWindowMode.get(mode) : undefined)
					?? defaultNavigation
					?? SESSIONS_NAVIGATION_CONTAINER_ID;
				const context = entry.browserContext?.get();
				if (entry.content === 'conversation' && context) {
					entry = { ...entry, detailsContainerId: context.detailsContainerId };
				}
				const conversationKey = context ? JSON.stringify([entry.id, context.id]) : entry.id;
				const draftKey = context?.draftId ? JSON.stringify([entry.id, context.draftId]) : undefined;
				if (entry.chatSource && draftKey && draftKey !== conversationKey) {
					const visibility = this.visibility.get(draftKey);
					if (visibility) {
						this.visibility.delete(draftKey);
						this.visibility.set(conversationKey, visibility);
					}
				}
				// Publish the mode, page and activity keys together so menus only refresh once.
				this.contextKeys.bufferChangeEvents(() => {
					this.activeEntry.set({ ...entry, conversation: { id: conversationKey, draftId: draftKey, thread: context?.thread }, chatActivityContext, sessionActivityContext: sessionActivityContext || undefined, agentWindowMode: mode }, undefined);
				});
				const productEditor = entry.content === 'editor';
				const documents = entry.content === 'documents';
				const chatConversation = this.chatConversation.get();
				if (chatConversation || documents && isChatConversationEntry(previousEntry)) {
					await this.workingSets.whenSettled();
					if (this.isDisposed) return;
				}
				// Navigation visibility belongs to the window, independently of the page's side content.
				const sidebarVisible = this.layout.isPartRequested('sidebar');
				const state = this.visibility.get(documents ? documentEntry.id : chatConversation ? conversationKey : entry.id) ?? {
					details: entry.showDetailsByDefault ?? entry.detailsContainerId !== undefined,
					documents: documents ? editorParts.hasDocumentEditors : this.hasConversationEditors,
				};
				const detailsContainerId = !documents && state.details ? entry.detailsContainerId : undefined;
				// A previously expanded empty pane must not reopen after the last artifact closes.
				const closedLastArtifact = previousEntry?.editorTool === 'artifacts' && !editorParts.artifactsGroup.inputs.length;
				const collapsePane = chatConversation && (leavingSidebarFile || (closedLastArtifact && !this.hasConversationEditors));
				const showSidePane = keepingSidebarFile || (state.documents && !collapsePane);
				this.layout.updateParts(() => {
					editorParts.setDocumentGroupsVisible(documents || chatConversation);
					this.editor.setGroupVisible(this.pageGroupId, productEditor && targetGroup === this.pageGroupId);
					this.editor.setGroupVisible(editorParts.artifactsGroup.id, productEditor && targetGroup === editorParts.artifactsGroup.id);
					if (targetGroup === this.pageGroupId) this.editor.groups.find(group => group.id === this.pageGroupId)!.setTitleVisible(entry.showEditorTabs !== false);
					if (!productEditor && editorParts.isProductGroup(this.editor.activeGroup.id)) {
						const group = this.editor.groups.find(group => !editorParts.isProductGroup(group.id) && this.editor.isGroupVisible(group.id));
						if (group) this.editor.activateGroup(group.id);
					}
					// Hide an outgoing conversation before separating editor details so transient minimum widths cannot shrink navigation.
					if (!productEditor) { this.layout.setPrimaryPart('sessions'); }
					if (!keepingSidebarFile) this.layout.setPartAvailable('sessions', !productEditor || entry.sessionsVisibility === 'visible');
					this.layout.setAuxiliaryBarDocked(documents ? 'files' : productEditor && entry.detailsContainerId ? { containerId: entry.detailsContainerId, host: entry.editorTool ?? 'page' } : undefined);
					if (productEditor) { this.layout.setPrimaryPart('editor'); }
					this.setVisible('editor', productEditor || (showSidePane && (documents || chatConversation || this.hasConversationEditors)));
					if (showSidePane && (documents || chatConversation) && !(this.editor as EditorParts).area.hasContent) {
						(this.editor as EditorParts).showEmptyGroup();
					}
					if (detailsContainerId) this.layout.showPart('auxiliarybar');
					else if (!documents) this.layout.hidePart('auxiliarybar');
				});
				const focus = options?.focus ?? entry.focus ?? (entry.content === 'conversation' ? 'conversation' : 'editor');
				const focusSidebar = !options?.preserveFocus && focus === 'sidebar' && sidebarVisible && !this.customViews.activeCustomView.get();
				// Keep the workspace sidebar attached while only the central page changes.
				if (chatConversation && detailsContainerId) {
					await this.views.openViewContainer(detailsContainerId, false);
					if (this.isDisposed) return;
				}
				const sidebar = await this.openEntrySidebar(focusSidebar);
				if (this.isDisposed) { return; }
				this.setVisible('sidebar', sidebarVisible);
				if (documents && !this.customViews.activeCustomView.get()) {
					const filesDetailsOpen = (this.editor as EditorParts).filesDetailsOpen
						|| this.storage.getBoolean('sessions.code.filesVisible', StorageScope.PROFILE, false);
					// A retained Files preference must not open a side pane that is closed.
					await this.workingSets.whenSettled();
					if (this.isDisposed) return;
					editorParts.activateDocumentGroup();
					await this.reconcileDocumentTools(editorParts);
					if (this.isDisposed) return;
					if (this.layout.isPartRequested('editor') && filesDetailsOpen && editorParts.fileEditorsVisible) {
						if (!editorParts.filesDetailsOpen) editorParts.filesPart.showDetails();
						this.layout.showPart('editor');
					}
					await this.workingSets.checkpointEntry();
				}
				if (this.isDisposed) { return; }
				if (entry.editorInput) entry.onDidActivateEditor?.(entry.editorInput);
				this.storage.store(activeEntryKey, entry.restoreCommand, StorageScope.WORKSPACE, StorageTarget.MACHINE);
				this.storage.store(AGENT_WINDOW_MODE_STORAGE_KEY, mode, StorageScope.WORKSPACE, StorageTarget.MACHINE);
				// Reveal the first composition before handing focus to any of its Parts.
				this.layout.mainContainer.classList.remove('restoring-entry');
				// Retain the feature's initializer so history restores its selected workspace as well as its host.
				const destination = inheritsWindowMode ? { ...editorEntry, agentWindowMode: mode } : editorEntry;
				const selection = this.sessions.codeHost.selection.get();
				const navigationId = entry.editorInput
					? JSON.stringify([entry.id, mode, extUri.getComparisonKey(entry.editorInput.resource)]) : entry.id;
				if (!this.customViews.activeCustomView.get()) this.sessions.recordEntryNavigation(navigationId, async () => {
					if (destination.content !== 'editor' && !destination.chatSource && selection) this.sessions.activateSelection(selection, { source: 'history' });
					await this.openEntry(destination, initialize, destination.content === 'documents' ? { focus: 'conversation' } : undefined);
				}, entry.content !== 'editor' && !(documents && entry.chatSource));
				if (options?.preserveFocus || keepingSidebarFile || this.customViews.activeCustomView.get()) { return; }
				if (focus === 'conversation') { this.layout.focus(); }
				else if (focus === 'editor') {
					if (!documents) this.editors.focusActiveEditor();
					else if (this.layout.isPartVisible('editor')) editorParts.focusDocuments();
					else this.layout.focus();
				}
				else if (!sidebarVisible) { this.layout.focus(); }
				else if (focusSidebar) { sidebar?.focus(); }
			} finally { this.isChangingContent = false; }
		});
		if (!isCurrent && options?.source !== 'restore' && this.customViews.activeCustomView.get()) { this.customViews.hideCustomView(); }
		return operation;
	}

	private openEntrySidebar(reopen: boolean): ReturnType<IViewsService['openViewContainer']> {
		if (this.entrySidebarId === undefined) { return Promise.resolve(null); }
		const customView = this.customViews.activeCustomView.get();
		const customViewSidebarId = customView?.sidebarContainerId;
		const sidebarId = customViewSidebarId ?? this.entrySidebarId;
		this.appliedCustomViewSidebarId = customViewSidebarId;
		if (customView?.editorInput) {
			return this.panes.openPaneComposite(sidebarId, ViewContainerLocation.Sidebar, false, { reveal: false }).then(view => view ?? null);
		}
		return reopen || this.views.getVisibleViewContainer(ViewContainerLocation.Sidebar)?.id !== sidebarId
			? this.views.openViewContainer(sidebarId, false)
			: Promise.resolve(null);
	}

	public async replaceEditorResource(sourceGroupId: number, input: IResourceEditorInput, replacement: IResourceEditorInput): Promise<void> {
		const parts = this.editor as EditorParts;
		const source = parts.groups.find(group => group.id === sourceGroupId);
		if (!source) throw new RangeError(`Unknown editor group '${sourceGroupId}'`);
		const inputKey = extUri.getComparisonKey(input.resource);
		const entry = parts.isProductGroup(sourceGroupId) ? this.editorEntries.get(inputKey) : undefined;
		if (!entry) return parts.replaceEditorResource(source, input, replacement);
		const replacementKey = extUri.getComparisonKey(replacement.resource);
		const previous = this.editorEntries.get(replacementKey);
		// The editor group publishes activation before the old tab closes.
		this.editorEntries.set(replacementKey, { ...entry, editorInput: replacement });
		try {
			await parts.replaceEditorResource(source, input, replacement);
		} catch (error) {
			if (previous) this.editorEntries.set(replacementKey, previous);
			else this.editorEntries.delete(replacementKey);
			throw error;
		}
		if (inputKey !== replacementKey) this.editorEntries.delete(inputKey);
		const active = this.activeEntry.get();
		if (active?.editorInput && extUri.isEqual(active.editorInput.resource, input.resource)) {
			this.activeEntry.set({ ...active, editorInput: replacement }, undefined);
		}
		entry.onEditorInputReplaced?.(input, replacement);
	}

	public closeConversationEditor(input: IResourceEditorInput): Promise<void> {
		const group = this.getConversationGroup('browser');
		return this.runOperation(async () => {
			if (!group || group !== this.getConversationGroup('browser') || !group.inputs.includes(input)) return;
			this.isChangingContent = true;
			try { await group.closeEditor(input); }
			finally { this.isChangingContent = false; }
		});
	}

	public setConversationVisible(visible: boolean, options?: { readonly preserveFocus?: boolean; }): Promise<void> {
		const entry = this.activeEntry.get();
		return this.runOperation(async () => {
			if (entry !== this.activeEntry.get()) return;
			if (!entry?.sessionsVisibility && !this.isDocumentContent && !this.chatConversation.get() && !this.hasConversationEditors) {
				throw new Error('The active entry does not support a conversation beside its editor.');
			}
			const file = visible && !this.layout.isPartAvailable('sessions') ? this.activeSidebarFileEditor : undefined;
			if (file && entry?.openDocumentConversation) {
				const controller = new AbortController();
				using cancel = this._register(toDisposable(() => controller.abort()));
				try { await entry.openDocumentConversation(file.resource, controller.signal); }
				finally { this._store.delete(cancel); }
				if (this.isDisposed || this.customViews.activeCustomView.get() || this.activeSidebarFileEditor !== file) return;
			}
			this.layout.updateParts(() => this.layout.setPartAvailable('sessions', visible));
			if (options?.preserveFocus) return;
			if (visible) { this.layout.focus(); }
			else { this.editors.focusActiveEditor(); }
		});
	}

	private setVisible(id: 'sidebar' | 'editor', visible: boolean): void {
		if (visible) { this.layout.showPart(id); }
		else { this.layout.hidePart(id); }
	}

	private saveArtifactEditors(parts: EditorParts): void {
		if (!this.artifactsRestored || this.isDisposed || this.lifecycle.willShutdown) return;
		const state = parts.artifactsPart.saveWorkingSet('artifacts');
		const groups = state.groups.map(group => {
			const editors = group.editors.filter(tab => !isUntitledArtifact(this.storage, EditorInputSerializers.deserialize(tab.input).resource));
			return { ...group, editors, activeEditorIndex: editors.length ? Math.max(0, editors.indexOf(group.editors[group.activeEditorIndex])) : -1 };
		});
		this.storage.store(artifactEditorsKey, groups.some(group => group.editors.length) ? JSON.stringify({ ...state, groups }) : undefined, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	/** Defer opening retained artifacts until Chat first needs them. Only the selected tab prepares a conversation. */
	private async restoreArtifactEditors(parts: EditorParts, selected: IAgentWindowEntry): Promise<void> {
		const saved = this.storage.get(artifactEditorsKey, StorageScope.WORKSPACE);
		if (!saved) return;
		let state: EditorWorkingSet;
		try {
			state = parseEditorWorkingSet(JSON.parse(saved), parts.artifactsGroup.id);
		} catch {
			this.storage.remove(artifactEditorsKey, StorageScope.WORKSPACE);
			return;
		}
		if (state.groups.length !== 1) return;
		const group = parts.artifactsGroup;
		for (const tab of state.groups[0]!.editors) {
			if (this.isDisposed) return;
			try {
				const input = EditorInputSerializers.deserialize(tab.input);
				const entry = selected.editorInput && extUri.isEqual(input.resource, selected.editorInput.resource)
					? selected : await restoreArtifactEntry(this.instantiation, input);
				if (!entry?.editorInput || this.isDisposed) continue;
				const options = { pinned: true, inactive: true, preserveFocus: true, restoring: true, ignoreError: true };
				await group.openEditor(entry.editorInput, options);
				group.restoreEditorViewState(entry.editorInput, tab.viewState);
				if (tab.sticky) group.stickEditor(entry.editorInput);
				this.editorEntries.set(extUri.getComparisonKey(input.resource), entry);
			} catch (error) {
				// An unavailable document must not prevent opening its neighbors.
				if (!this.isDisposed) this.notifications.error(String(error));
			}
		}
	}

	private saveVisibility(): void {
		const entry = this.activeEntry.get();
		if (this.isDisposed || this.isChangingContent || !entry || this.customViews.activeCustomView.get()) { return; }
		if (entry.editorTool === 'artifacts') this.saveArtifactEditors(this.editor as EditorParts);
		const files = this.isDocumentContent ? (this.editor as EditorParts) : undefined;
		const chatConversation = this.chatConversation.get();
		const key = files ? documentEntry.id : chatConversation ? entry.conversation?.id ?? entry.id : entry.id;
		// A file opened on its own does not become the conversation's side panel on return.
		const documents = (this.isDocumentContent || chatConversation || this.hasConversationEditors) && this.layout.isPartRequested('editor')
			&& (!this.activeSidebarFileEditor || this.layout.isPartAvailable('sessions'));
		if (chatConversation && !entry.detailsContainerId && key !== entry.id && !documents && !this.hasConversationEditors) this.visibility.delete(key);
		else this.visibility.set(key, {
			// File navigation belongs to the retained editor group, independently of properties.
			details: files?.filesDetailsOpen ?? (entry.detailsContainerId !== undefined && this.layout.isPartRequested('auxiliarybar')),
			documents,
		});
		this.storage.store(visibilityKey, JSON.stringify(Object.fromEntries(this.visibility)), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private async reconcileDocumentTools(editor: EditorParts, signal?: AbortSignal): Promise<void> {
		const selection = this.sessions.codeHost.selection.get();
		if (!selection) return;
		const key = referenceKey(referenceForSelection(selection));
		const isCurrent = (): boolean => {
			const active = this.sessions.codeHost.selection.get();
			return !signal?.aborted && !this.isDisposed && this.isDocumentContent && active !== undefined && referenceKey(referenceForSelection(active)) === key;
		};
		const groups = editor.documentGroups;
		const isCurrentGroup = (group: IEditorGroupView): boolean => isCurrent() && editor.mainWindowGroups.includes(group);
		if (await retargetSessionChangesEditors(selection, groups, isCurrentGroup)) {
			await refreshDockedEditors(this.editors, groups, isCurrentGroup);
		}
	}

	public async restore(): Promise<void> {
		await this.workingSets.whenSettled();
		if (this.isDisposed) { return; }
		const desktopNew = CommandsRegistry.hasCommand('sessions.open.new');
		const savedMode = this.storage.get(AGENT_WINDOW_MODE_STORAGE_KEY, StorageScope.WORKSPACE);
		if (this.initialMode && savedMode && this.initialMode !== savedMode) this.customViews.hideCustomView();
		if (this.initialMode === 'code') {
			await this.restoreSavedEntry('sessions.open.code');
		} else if (desktopNew && this.lifecycle.startupKind === StartupKind.NewWindow) {
			this.customViews.hideCustomView();
			await this.commands.executeCommand('sessions.open.new', 'startup');
		} else {
			await this.restoreSavedEntry(desktopNew ? 'sessions.open.new' : 'sessions.open.chat');
		}
		if (this.isDisposed) { return; }
		for (const key of ['sessions.layout.activeMode', 'sessions.layout.primaryPage', 'sessions.activityBar.activePage', 'sessions.layout.primaryEditor']) {
			this.storage.remove(key, StorageScope.WORKSPACE);
		}
	}

	private async restoreSavedEntry(defaultEntry: string): Promise<void> {
		const savedMode = this.storage.get(AGENT_WINDOW_MODE_STORAGE_KEY, StorageScope.WORKSPACE);
		const mode = this.initialMode ?? (savedMode === 'code' ? 'code' : 'chat');
		const scopedKey = agentWindowStateKey(activeEntryKey, mode);
		const key = !this.initialMode || this.initialMode === savedMode ? activeEntryKey : scopedKey;
		const saved = this.customViews.activeCustomView.get()?.entryCommand ?? this.storage.get(key, StorageScope.WORKSPACE)
			?? (key === activeEntryKey ? this.storage.get(scopedKey, StorageScope.WORKSPACE) : undefined);
		if (mode === 'code') defaultEntry = documentEntry.restoreCommand;
		// These names describe the discarded storage format, not runtime product selection.
		const oldEditor = this.storage.get('sessions.layout.primaryEditor', StorageScope.WORKSPACE);
		const oldEntry = this.storage.get('sessions.layout.activeMode', StorageScope.WORKSPACE)
			?? this.storage.get('sessions.layout.primaryPage', StorageScope.WORKSPACE)
			?? this.storage.get('sessions.activityBar.activePage', StorageScope.WORKSPACE)
			?? (oldEditor ? URI.parse(oldEditor).scheme.replace(/^ash-/, '') : undefined);
		const oldCommands: Readonly<Record<string, string>> = {
			chat: 'sessions.open.chat', code: 'sessions.open.code', teams: 'sessions.open.teams', colab: 'sessions.open.teams',
			creator: 'sessions.restore.artifacts', design: 'sessions.restore.artifactsDesign',
		};
		if (!saved && oldEntry !== undefined && !Object.hasOwn(oldCommands, oldEntry)) {
			throw new TypeError(localize('sessions.layout.invalidState', 'Saved session editor layout is invalid.'));
		}
		// Normalize saved navigation state without registering the retired command IDs again.
		const requested = (saved ?? (oldEntry ? oldCommands[oldEntry]! : defaultEntry))
			.replace(/^(?:sessions\.open\.trace|ash\.chatDebug\.resume)$/u, OpenChatDebugCommandId)
			.replace(/^sessions\.(show|open|restore)\.creator/u, 'sessions.$1.artifacts')
			.replace(/^sessions\.creator\./u, 'sessions.artifacts.')
			.replace(/^sessions\.restore\.artifactsDocs$/u, 'sessions.restore.docs');
		const available = CommandsRegistry.hasCommand(requested);
		// Entry commands can disappear during development or when a contribution is
		// removed. Discard stale navigation state without invoking an unknown command.
		if (!available) { this.storage.remove(key, StorageScope.WORKSPACE); }
		const command = available ? requested : defaultEntry;
		await this.commands.executeCommand(command, 'restore');
	}
}
