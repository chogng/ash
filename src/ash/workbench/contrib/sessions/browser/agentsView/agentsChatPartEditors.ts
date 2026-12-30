import './media/agentsChatPart.css';
import { Dimension, getWindow, h, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../../base/browser/observer.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { TaskQueue } from '../../../../../base/common/async.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import type { IEditorGroupView } from '../../../../browser/parts/editor/editor.js';
import type { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { IEditorPartsService } from '../../../../browser/parts/editor/editorParts.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { GroupDirection } from '../../../../services/editor/common/editorGroupsService.js';
import { EditorInputSerializerRegistry } from '../../../../services/editor/common/editorInputSerializer.js';
import type { EditorPartChangeEvent } from '../../../../services/editor/common/editorState.js';
import type { EditorWorkingSet } from '../../../../services/editor/common/editorWorkingSet.js';
import type { IChatViewPaneEntry } from '../../../chat/browser/widgetHosts/viewPane/chatViewPane.js';
import { ChatEditorInput } from '../../../chat/browser/widgetHosts/editor/chatEditorInput.js';
import { ChatWindowEditorInput } from '../../../chatWindow/browser/chatWindowParts.js';
import type { ChatWidgetModel } from '../chat/chatWidgetModel.js';
import { Menus } from '../menus.js';
import { getSessionChatResource } from '../sessionsChatWindowProvider.js';
import { InAgentsChatPartContext } from './agentsChatPartContext.js';

type Tab = IChatViewPaneEntry<ChatWidgetModel>;

interface ChatEditor {
	tab: Tab;
	closing?: boolean;
	recordClose?: boolean;
	readonly input: ChatWindowEditorInput;
	readonly slot: HTMLElement;
}

interface ChatEditorDelegate {
	select(id: string): void;
	closed(tab: Tab, nextId: string | undefined, record: boolean): void;
	actions(id: string, order: readonly string[]): readonly IAction[];
	changed(): void;
	hide(): void;
	canTransfer(input?: ChatEditorInput): boolean;
	returnToChat(input: ChatEditorInput): Promise<void>;
	tabsHost(visible: boolean): HTMLElement | undefined;
}

/** Owns only group geometry and editor inputs. Each input borrows a retained conversation. */
export class AgentsChatPartEditors extends Disposable {
	readonly part: IEditorPart;
	private readonly editors = new Map<Tab['pane'], ChatEditor>();
	private readonly queue = new TaskQueue();
	private readonly container: HTMLElement;
	private readonly contentSize = this._register(new MutableDisposable());
	private readonly contentFrame = this._register(new MutableDisposable());
	private updating = false;
	private showTabs = true;
	private selected: Tab | undefined;
	private restoring: EditorWorkingSet | undefined;

	constructor(
		parent: HTMLElement,
		private readonly delegate: ChatEditorDelegate,
		restored: EditorWorkingSet | undefined,
		@IEditorPartsService parts: IEditorPartsService,
		@IContextKeyService keys: IContextKeyService,
		@IMenuService menuService: IMenuService,
		@IContextMenuService contextMenuProvider: IContextMenuService,
	) {
		super();
		this.restoring = restored;
		this.container = h(parent.ownerDocument, 'div', { className: 'ash-agents-chat-part' });
		parent.append(this.container);
		this._register(toDisposable(() => this.container.remove()));
		const context = this._register(keys.createScoped(this.container));
		InAgentsChatPartContext.bindTo(context).set(true);

		const serializers = new EditorInputSerializerRegistry();
		this._register(serializers.register({
			typeId: ChatWindowEditorInput.ID,
			canSerialize: input => !!this.lookup(input),
			serialize: input => this.lookup(input)!.tab.id,
			deserialize: id => {
				const editor = [...this.editors.values()].find(editor => editor.tab.id === id);
				if (!editor) throw new Error('Unknown Chat tab');
				return editor.input;
			},
		}));
		const accepts = (input: IResourceEditorInput) => !!this.lookup(input);
		this.part = this._register(parts.createEditorPart(this.container, {
			contextKeyService: context,
			titleActions: { menuService, contextMenuProvider },
			groupViewOptions: {
				minimumWidth: 200, tabOverflow: 'menu',
				tabsMode: 'multiple', tabListLabel: localize('chat.sessions.tabs', 'Opened sessions'),
				showHeader: true, showHeaderFor: () => false,
				menuIds: { editorActions: Menus.AgentsChatGroup },
				getTabActions: input => {
					const editor = this.lookup(input);
					const group = editor && this.groupOf(editor.input);
					return editor && group ? delegate.actions(editor.tab.id, this.tabOrder(group)) : [];
				},
			},
			supportsGroupSplitting: true,
			getExternalDragInput: input => {
				const tab = this.lookup(input)?.tab;
				return tab && !tab.detached && delegate.canTransfer() ? new ChatEditorInput(tab.id, tab.label) : undefined;
			},
			canDropEditor: input => accepts(input) || (input instanceof ChatEditorInput && delegate.canTransfer(input)),
			handleEditorDrop: ({ input, target, targetInput, position, inputs, wholeGroup }) => {
				if (!(input instanceof ChatEditorInput)) return false;
				if (wholeGroup || (inputs && inputs.length > 1)) return true;
				this.part.activateGroup(target.id);
				void delegate.returnToChat(input).then(async () => {
					await this.whenReady();
					const returned = [...this.editors.values()].find(editor => editor.tab.id === input.paneId);
					if (returned && target.inputs.includes(returned.input)) {
						target.moveEditor(returned.input, target.getEditorInsertionIndex(targetInput, position));
						target.focus();
					}
				}).catch(onUnexpectedError);
				return true;
			},
			inputSerializers: serializers,
			preserveSplitWeights: true,
			// Opening a local chat must not reveal the main editor or restore a file input.
			revealOnOpen: undefined,
			prepareRestoredInput: undefined,
			beforeCloseEditor: async resource => {
				const editor = [...this.editors.values()].find(editor => editor.input.resource.toString() === resource.toString());
				if (editor && !editor.tab.detached) await editor.tab.pane.captureDraft();
				if (editor && !this.isDisposed && this.editors.get(editor.tab.pane) === editor &&
					![...this.editors.values()].some(other => other !== editor && !other.tab.detached && !other.closing)) {
					this.delegate.hide();
					return false;
				}
				return true;
			},
		}));
		this.part.domNode.dataset.part = 'chatEditor';
		this.part.domNode.setAttribute('aria-label', localize({ bundle: 'ash.views', key: 'chat' }, 'Chat'));
		this._register(parts.registerEditorPart(this.part, accepts, () => this.part.focus()));
		this._register(this.part.onDidChangeEditors(event => this.onEditorsChanged(event)));
		this._register(observeElementSize(this.container, size => this.part.layout(size)));
		this.part.layout(new Dimension(this.container.clientWidth, this.container.clientHeight));
		this._register(toDisposable(() => {
			this.queue.clearPending();
			for (const editor of this.editors.values()) editor.input.dispose();
			this.editors.clear();
		}));
	}

	private lookup(input: IResourceEditorInput | undefined): ChatEditor | undefined {
		return input instanceof ChatWindowEditorInput ? [...this.editors.values()].find(editor => editor.input === input) : undefined;
	}

	private groupOf(input: ChatWindowEditorInput): IEditorGroupView | undefined {
		return this.part.groups.find(group => group.inputs.includes(input));
	}

	groupFor(tab: Tab): IEditorGroupView | undefined {
		const editor = this.editors.get(tab.pane);
		return editor && this.groupOf(editor.input);
	}

	private createEditor(tab: Tab): ChatEditor {
		const slot = h(this.container.ownerDocument, 'div', { className: 'ash-agents-chat-slot' });
		const editor: ChatEditor = {
			tab, slot,
			input: new ChatWindowEditorInput(getSessionChatResource(tab.pane.model.selectedSession), tab.label, slot,
				parent => parent.append(slot),
				visible => {
					if (!editor.tab.detached && !tab.pane.isDisposed && slot.contains(tab.pane.element)) tab.pane.setVisible(visible);
				},
				() => editor.tab.detached ? editor.tab.detached.placeholder.querySelector('button')?.focus() : tab.pane.focus(),
				undefined, undefined, id => !!this.part.getGroup(id)),
		};
		return editor;
	}

	/** Reconcile the catalog without recreating widgets or moving tabs on metadata updates. */
	update(tabs: readonly Tab[], selected: Tab | undefined, showTabs: boolean, initializing: boolean): void {
		this.showTabs = showTabs;
		this.container.hidden = !tabs.length;
		const changedSelection = selected?.pane !== this.selected?.pane;
		this.selected = selected;
		if (changedSelection) {
			// The editor grid positions its panes absolutely. In stacked mode the host
			// still needs the widget's intrinsic height as the composer grows.
			this.contentFrame.clear();
			this.contentSize.value = selected && observeElementSize(selected.pane.element, size => {
				if (!size.height) return;
				// Resizing the grid can deliver another observation of the same pane.
				this.contentFrame.value = scheduleAtNextAnimationFrame(getWindow(this.container), () => {
					this.container.style.setProperty('--ash-chat-stacked-height', `${Math.ceil(size.height)}px`);
				});
			});
		}
		const current = new Set(tabs.map(tab => tab.pane));
		let changed = false;
		for (const [pane, editor] of this.editors) {
			if (current.has(pane)) continue;
			this.editors.delete(pane);
			const group = this.groupOf(editor.input);
			if (group) void group.closeEditor(editor.input, { reason: 'move', skipConfirmation: true }).catch(onUnexpectedError);
			// A pending open still needs its input's label listener until the group commits.
			if (!group && this.updating) void this.whenReady().then(() => editor.input.dispose());
			else editor.input.dispose();
			changed = true;
		}
		for (const tab of tabs) {
			let editor = this.editors.get(tab.pane);
			if (!editor) {
				editor = this.createEditor(tab);
				this.editors.set(tab.pane, editor);
				changed = true;
			}
			editor.tab = tab;
			editor.input.resource = getSessionChatResource(tab.pane.model.selectedSession);
			editor.input.setTitle(tab.label);
			const element = tab.detached?.placeholder ?? tab.pane.element;
			if (editor.slot.firstChild !== element) {
				editor.slot.replaceChildren(element);
				tab.pane.setTabId(tab.detached?.titleId);
				if (!tab.detached) {
					tab.pane.element.setAttribute('role', 'region');
					const group = this.groupOf(editor.input);
					tab.pane.setVisible(group ? group.activeInput === editor.input : selected?.pane === tab.pane);
				}
			}
		}
		this.updateHeaders();
		if (this.restoring && initializing) return;
		if (changed || changedSelection || this.restoring) void this.queue.scheduleSkipIfCleared(() => this.reconcile()).catch(onUnexpectedError);
	}

	private updateHeaders(): void {
		this.container.classList.toggle('single-group', this.part.count === 1);
		const host = this.delegate.tabsHost(this.showTabs && this.part.count === 1 && !!this.editors.size);
		for (const group of this.part.groups) {
			group.setTabStripHost(host);
			group.setTitleVisible(this.showTabs);
		}
	}

	async whenReady(): Promise<void> {
		await this.queue.scheduleSkipIfCleared(() => undefined);
	}

	private async reconcile(): Promise<void> {
		this.updating = true;
		try {
			if (this.restoring) {
				const saved = this.restoring;
				const available = new Set([...this.editors.values()].map(editor => editor.tab.id));
				const groups = saved.groups.map(group => {
					const active = group.editors[group.activeEditorIndex];
					const editors = group.editors.filter(({ input, paneId }) => (!paneId || paneId === ChatWindowEditorInput.ID) && input.typeId === ChatWindowEditorInput.ID &&
						typeof input.value === 'string' && available.delete(input.value));
					return { ...group, editors, activeEditorIndex: active ? editors.indexOf(active) : -1 };
				});
				await this.part.applyWorkingSet({ ...saved, groups }, { allocateNewGroupIds: true, preserveFocus: true, excludeEmptyGroups: true });
				this.restoring = undefined;
				if (this.isDisposed) return;
				this.updateHeaders();
			}
			for (const { input, closing, tab } of this.editors.values()) {
				if (this.isDisposed) return;
				if (closing || this.groupOf(input)) continue;
				const group = this.part.activeGroup;
				await group.openEditor(input, { pinned: true, inactive: tab.pane !== this.selected?.pane, preserveFocus: true });
				// A widget can move to another host while the pane is opening.
				if (!this.isDisposed && !this.lookup(input) && group.inputs.includes(input)) {
					await group.closeEditor(input, { reason: 'move', skipConfirmation: true });
				}
			}
			if (this.isDisposed) return;
			const input = this.selected && this.editors.get(this.selected.pane)?.input;
			const group = input && this.groupOf(input);
			if (group && input) {
				if (group.activeInput !== input) group.activateEditor(input);
				if (this.part.activeGroup !== group) this.part.activateGroup(group.id);
			}
			this.delegate.changed();
		} finally {
			this.updating = false;
		}
	}

	async close(tab: Tab, record: boolean): Promise<void> {
		await this.whenReady();
		const editor = this.editors.get(tab.pane);
		const group = editor && this.groupOf(editor.input);
		if (!editor || !group || editor.closing) return;
		editor.recordClose = record;
		try {
			await group.closeEditor(editor.input);
		} finally {
			editor.recordClose = undefined;
		}
	}

	async split(tab: Tab, direction: GroupDirection, previous: Tab | undefined): Promise<void> {
		await this.queue.scheduleSkipIfCleared(async () => {
			const input = this.editors.get(tab.pane)?.input;
			const source = input && this.groupOf(input);
			if (!source || !input) return;
			if (source.inputs.length > 1) {
				const target = this.part.addGroup(source, direction);
				try {
					await source.moveEditorTo(input, target, 0);
				} catch (error) {
					if (!target.inputs.length) await this.part.removeGroup(target);
					throw error;
				}
				// The original group keeps the conversation the user was reading before New Chat.
				const retained = previous && this.editors.get(previous.pane)?.input;
				if (retained && source.inputs.includes(retained)) source.activateEditor(retained);
				this.part.activateGroup(target.id);
			}
			this.part.focus();
			this.delegate.changed();
		});
	}

	private onEditorsChanged(event: EditorPartChangeEvent): void {
		if (this.updating || this.isDisposed) return;
		if (event.kind === 'groupChanged' && event.event.kind === 'editorClosed' && event.event.reason === 'close') {
			const editor = this.lookup(event.event.editor.input);
			if (!editor) return;
			// Removing an empty group can change selection before the close reaches the catalog.
			editor.closing = true;
			queueMicrotask(() => {
				if (this.isDisposed || this.groupOf(editor.input)) return;
				this.delegate.closed(editor.tab, this.lookup(this.part.activeInput)?.tab.id, editor.recordClose ?? true);
			});
		}
		if (event.kind === 'activeGroupChanged' || event.kind === 'groupChanged' && event.event.kind === 'activeEditorChanged') {
			const active = this.lookup(this.part.activeInput);
			if (active && active.tab.pane !== this.selected?.pane) this.delegate.select(active.tab.id);
		}
		if (event.kind === 'groupRemoved' || event.kind === 'groupAdded') this.updateHeaders();
		this.delegate.changed();
	}

	private tabOrder(group: IEditorGroupView): string[] {
		return group.inputs.flatMap(input => {
			const editor = this.lookup(input);
			return editor ? [editor.tab.id] : [];
		});
	}

	save(): EditorWorkingSet | undefined {
		return this.restoring ?? (this.editors.size ? this.part.saveWorkingSet('chat') : undefined);
	}
}
