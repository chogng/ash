import { PartGrid, type IPartGridView } from '../../../browser/parts/partGrid/partGrid.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IDimension } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { Orientation, type SplitView } from '../../../../base/browser/ui/splitview/splitview.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { IEditorPart } from '../../../browser/parts/editor/editorPart.js';
import { decideStackedChatInputOnly, stackedChatExpandedSize } from '../common/chatWindowInputOnly.js';
import { ChatWindowLayoutMode, ChatWindowTerminalPosition } from '../common/chatWindowLayout.js';

/** Owns window geometry while the existing Parts retain their editor groups and focus. */
export class ChatWindowGrid extends Disposable {
	readonly partGrid: PartGrid;
	private readonly topology = this._register(new DisposableStore());
	private readonly composerObserver = this._register(new MutableDisposable());
	private readonly composerChanged = this._register(new Emitter<number | undefined>());
	private readonly layoutChanged = this._register(new Emitter<void>());
	readonly onDidChangeLayout = this.layoutChanged.event;

	private body!: SplitView;
	private terminalSplit!: SplitView;
	private stacked = false;
	private chatVisible = true;
	private mainVisible = false;
	private terminalsVisible = false;
	private _terminalPosition = ChatWindowTerminalPosition.FullWidth;
	private _inputOnly = false;
	private composerHeight = 0;
	private expandedHeight = 0;

	constructor(container: HTMLElement, private readonly chat: IEditorPart, private readonly main: IEditorPart, private readonly terminal: IEditorPart, context: IContextKeyService) {
		super();
		this.partGrid = this._register(new PartGrid(container, context));
		this.rebuild();
	}

	get mode(): ChatWindowLayoutMode { return this.stacked ? ChatWindowLayoutMode.Stacked : ChatWindowLayoutMode.SideBySide; }
	get terminalPosition(): ChatWindowTerminalPosition { return this._terminalPosition; }
	get inputOnly(): boolean { return this._inputOnly; }
	get canToggleConversation(): boolean { return this.chatVisible && this.stacked && this.mainVisible && this.composerHeight > 0; }
	private get mainIndex(): number { return this.stacked ? 0 : 1; }
	private get chatIndex(): number { return 1 - this.mainIndex; }
	private get collapsedHeight(): number { return Math.max(119, this.composerHeight); }
	get sizes(): { readonly main: number; readonly terminals: number; } {
		return { main: this.body.getViewLayoutSize(this.mainIndex), terminals: this.terminalSplit.getViewLayoutSize(1) };
	}

	setLayoutMode(mode: ChatWindowLayoutMode): void {
		if (this.mode === mode) return;
		this.stacked = mode === ChatWindowLayoutMode.Stacked;
		this.rebuild();
		this.layoutChanged.fire();
	}

	setTerminalPosition(position: ChatWindowTerminalPosition): void {
		if (this.terminalPosition === position) return;
		const sizes = this.sizes;
		this._terminalPosition = position;
		this.rebuild(sizes);
		this.layoutChanged.fire();
	}

	toggleConversation(): void {
		if (this.canToggleConversation) this.setInputOnly(!this.inputOnly);
	}

	setInputOnly(inputOnly: boolean): void {
		if (this.inputOnly === inputOnly) return;
		if (this.canToggleConversation && inputOnly) this.expandedHeight = this.body.getViewLayoutSize(this.chatIndex);
		this._inputOnly = inputOnly;
		this.updateConversation();
		if (this.canToggleConversation) {
			const size = inputOnly ? this.collapsedHeight : stackedChatExpandedSize(this.collapsedHeight, this.expandedHeight);
			this.body.resizeView(this.chatIndex, size);
		}
		this.layoutChanged.fire();
	}

	observeComposer(): void {
		this.composerObserver.clear();
		const input = this.chat.domNode.querySelector<HTMLElement>('.ash-chat-window-editor:not([hidden]) .ash-chat:not([hidden]) > .ash-chat-input-part');
		const measure = () => {
			const chrome = this.chat.domNode.offsetHeight - (input?.closest<HTMLElement>('.ash-chat-window-editor')?.offsetHeight ?? 0);
			const height = input?.offsetHeight ? input.offsetHeight + Math.max(0, chrome) : 0;
			if (this.composerHeight === height) return;
			this.composerHeight = height;
			this.composerChanged.fire(undefined);
			this.updateConversation();
			this.fitComposer();
			this.layoutChanged.fire();
		};
		measure();
		if (input) this.composerObserver.value = observeElementSize(input, measure);
	}

	showMain(): void { this.setMainVisible(true); }
	hideMain(): void { this.setMainVisible(false); }

	setChatVisible(visible: boolean): void {
		if (this.chatVisible === visible) return;
		this.chatVisible = visible;
		this.rebuild(this.sizes);
		this.layoutChanged.fire();
	}

	private setMainVisible(visible: boolean): void {
		if (this.mainVisible === visible) return;
		const sizes = this.sizes;
		this.mainVisible = visible;
		this.rebuild({ ...sizes, main: 0 });
		this.layoutChanged.fire();
	}

	setTerminalsVisible(visible: boolean): void {
		if (this.terminalsVisible === visible) return;
		this.terminalsVisible = visible;
		this.terminalSplit.setViewVisible(1, visible);
		this.fitComposer();
	}

	restoreSizes(sizes: { readonly main: number; readonly terminals: number; }): void {
		if (this.mainVisible && sizes.main > 0) this.body.resizeView(this.mainIndex, sizes.main);
		if (this.terminalsVisible && sizes.terminals > 0) this.terminalSplit.resizeView(1, sizes.terminals);
		this.fitComposer();
	}

	layout(dimension: IDimension): void {
		this.partGrid.layout(dimension.width, dimension.height);
		this.fitComposer();
	}

	private updateConversation(): void {
		this.partGrid.element.classList.toggle('input-only', this.canToggleConversation && this.inputOnly);
	}

	private fitComposer(): void {
		if (this.canToggleConversation && this.inputOnly && this.body.getViewLayoutSize(this.chatIndex) !== this.collapsedHeight) {
			this.body.resizeView(this.chatIndex, this.collapsedHeight);
		}
	}

	private rebuild(sizes?: { readonly main: number; readonly terminals: number; }): void {
		this.topology.clear();
		this.partGrid.arrange(() => {
			const chat = this.partGrid.partCell(this.chat);
			const main = this.partGrid.partCell(this.main);
			const terminal = { ...this.partGrid.partCell(this.terminal), minimumHeight: 100 };
			const dock = this.chatVisible && !this.stacked && this.mainVisible ? this.terminalPosition : ChatWindowTerminalPosition.FullWidth;
			const terminalBelow = (cell: IPartGridView) => {
				const branch = this.partGrid.split(Orientation.VERTICAL, cell, terminal, 'ash-chat-window-terminal-split');
				this.terminalSplit = branch.split;
				branch.split.setViewVisible(1, this.terminalsVisible);
				branch.split.resizeView(1, sizes?.terminals || 180);
				return branch.cell;
			};
			const chatCell = dock === ChatWindowTerminalPosition.UnderChat ? terminalBelow(chat) : chat;
			const mainCell = dock === ChatWindowTerminalPosition.UnderEditor ? terminalBelow(main) : main;
			const grid = this;
			const stackedChat: IPartGridView = {
				...chat,
				get minimumHeight() { return grid.collapsedHeight; },
				onDidChange: this.composerChanged.event,
			};
			const body = this.stacked
				? this.partGrid.split(Orientation.VERTICAL, mainCell, stackedChat, 'ash-chat-window-body')
				: this.partGrid.split(Orientation.HORIZONTAL, chatCell, mainCell, 'ash-chat-window-body');
			this.body = body.split;
			this.body.setViewVisible(this.mainIndex, this.mainVisible);
			this.body.setViewVisible(this.chatIndex, this.chatVisible);
			if (this.stacked) {
				this.body.getSash(0)?.element.setAttribute('aria-label',
					localize({ bundle: 'ash.workbench', key: 'chatWindow.conversationSash' }, 'Resize Chat'));
				this.topology.add(this.body.onDidSashChange(() => {
					if (!this.canToggleConversation) return;
					const size = this.body.getViewLayoutSize(this.chatIndex);
					this.setInputOnly(decideStackedChatInputOnly(size, this.collapsedHeight, this.inputOnly));
					this.fitComposer();
				}));
				this.topology.add(this.body.onDidSashReset(() => this.toggleConversation()));
			}
			if (dock !== ChatWindowTerminalPosition.FullWidth) return body.cell;
			const result = terminalBelow(body.cell);
			this.terminalSplit.setViewVisible(0, this.chatVisible || this.mainVisible);
			return result;
		});
		this.updateConversation();
		if (this.mainVisible && !sizes?.main) this.body.distributeViewSizes();
		this.restoreSizes(sizes ?? { main: 0, terminals: 180 });
	}
}
