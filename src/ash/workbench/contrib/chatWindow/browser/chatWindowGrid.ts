import { PartGrid } from '../../../browser/parts/partGrid/partGrid.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { type IDimension } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { LayoutPriority, Orientation, SerializableGrid, type ISerializedNode, type ISerializableView } from '../../../../base/browser/ui/grid/grid.js';
import type { IBoundarySashes, Sash } from '../../../../base/browser/ui/sash/sash.js';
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
	private readonly composerChanged = this._register(new Emitter<undefined>());
	private readonly layoutChanged = this._register(new Emitter<void>());
	readonly onDidChangeLayout = this.layoutChanged.event;

	private grid!: SerializableGrid<ISerializableView>;
	private chatView!: ISerializableView;
	private mainView!: ISerializableView;
	private terminalView!: ISerializableView;
	private dimension: IDimension = { width: 0, height: 0 };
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
	private get collapsedHeight(): number { return Math.max(119, this.composerHeight); }
	get sizes(): { readonly main: number; readonly terminals: number; } {
		const main = this.grid.getViewSize(this.mainView);
		return {
			main: this.stacked ? main.height : main.width,
			terminals: this.grid.getViewSize(this.terminalView).height,
		};
	}

	setLayoutMode(mode: ChatWindowLayoutMode): void {
		if (this.mode === mode) return;
		const { terminals } = this.sizes;
		this.stacked = mode === ChatWindowLayoutMode.Stacked;
		this.rebuild({ main: 0, terminals });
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
		if (this.canToggleConversation && inputOnly) this.expandedHeight = this.grid.getViewSize(this.chatView).height;
		this._inputOnly = inputOnly;
		this.updateConversation();
		if (this.canToggleConversation) {
			const size = inputOnly ? this.collapsedHeight : stackedChatExpandedSize(this.collapsedHeight, this.expandedHeight);
			this.grid.resizeView(this.chatView, { height: size });
		}
		this.layoutChanged.fire();
	}

	observeComposer(): void {
		this.composerObserver.clear();
		const input = this.chat.domNode.querySelector<HTMLElement>('.ash-chat-window-editor:not([hidden]) :is(.ash-chat, .ash-native-chat):not([hidden]) > .ash-chat-input-part');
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
		const { terminals } = this.sizes;
		this.chatVisible = visible;
		this.rebuild({ main: 0, terminals });
		this.layoutChanged.fire();
	}

	private setMainVisible(visible: boolean): void {
		if (this.mainVisible === visible) return;
		const { terminals } = this.sizes;
		this.mainVisible = visible;
		this.rebuild({ main: 0, terminals });
		this.layoutChanged.fire();
	}

	setTerminalsVisible(visible: boolean): void {
		if (this.terminalsVisible === visible) return;
		this.terminalsVisible = visible;
		this.grid.setViewVisible(this.terminalView, visible);
		this.fitComposer();
	}

	restoreSizes(sizes: { readonly main: number; readonly terminals: number; }): void {
		if (this.mainVisible && sizes.main > 0) this.grid.resizeView(this.mainView, this.stacked ? { height: sizes.main } : { width: sizes.main });
		if (this.terminalsVisible && sizes.terminals > 0) this.grid.resizeView(this.terminalView, { height: sizes.terminals });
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
		if (this.canToggleConversation && this.inputOnly && this.grid.getViewSize(this.chatView).height !== this.collapsedHeight) {
			this.grid.resizeView(this.chatView, { height: this.collapsedHeight });
		}
	}

	private rebuild(sizes?: { readonly main: number; readonly terminals: number; }): void {
		this.partGrid.arrange(() => {
			this.topology.clear();
			const host = this;
			let bodySash: Sash | undefined;
			let terminalSash: Sash | undefined;
			const chat = this.chatView = {
				...this.partGrid.partCell(this.chat),
				get minimumHeight() { return host.stacked ? host.collapsedHeight : 119; },
				onDidChange: this.composerChanged.event,
				setBoundarySashes: (sashes: IBoundarySashes) => { bodySash = sashes.top; },
			};
			const main = this.mainView = this.partGrid.partCell(this.main);
			const terminal = this.terminalView = {
				...this.partGrid.partCell(this.terminal), priority: LayoutPriority.Low, minimumHeight: 100,
				setBoundarySashes: (sashes: IBoundarySashes) => { terminalSash = sashes.top; },
			};
			const dock = this.chatVisible && !this.stacked && this.mainVisible ? this.terminalPosition : ChatWindowTerminalPosition.FullWidth;
			const { width, height } = this.dimension;
			const terminalHeight = sizes?.terminals && (this.chatVisible || this.mainVisible) && sizes.terminals < height ? sizes.terminals : 180;
			const available = Math.max(0, height - (this.terminalsVisible ? terminalHeight : 0));
			const extent = this.stacked ? available : width;
			const mainSize = sizes?.main || extent / 2;
			const terminalLeaf: ISerializedNode = {
				type: 'leaf', data: terminal, visible: this.terminalsVisible, size: terminalHeight,
			};
			const column = (view: ISerializableView, visible: boolean, size: number, position: ChatWindowTerminalPosition): ISerializedNode => {
				if (dock !== position) return { type: 'leaf', data: view, visible, size };
				return {
					type: 'branch', size,
					data: [{ type: 'leaf', data: view, size: available }, terminalLeaf],
				};
			};
			const mainCell = column(main, this.mainVisible, mainSize, ChatWindowTerminalPosition.UnderEditor);
			const chatCell = column(chat, this.chatVisible, Math.max(0, extent - mainSize), ChatWindowTerminalPosition.UnderChat);
			const body: ISerializedNode = {
				type: 'branch', size: available, data: [chatCell, mainCell],
			};
			const descriptor: ISerializedNode = dock !== ChatWindowTerminalPosition.FullWidth ? body : {
				type: 'branch', size: width,
				data: this.stacked ? [mainCell, chatCell, terminalLeaf] : [body, terminalLeaf],
			};
			const grid = this.grid = this.topology.add(SerializableGrid.deserialize<ISerializableView>(
				{ root: descriptor, orientation: dock === ChatWindowTerminalPosition.FullWidth ? Orientation.VERTICAL : Orientation.HORIZONTAL, width, height },
				{ fromJSON: data => data as ISerializableView },
				{ proportionalLayout: false, styles: { separatorBorder: 'var(--ash-border)' } },
			));
			grid.element.classList.add('ash-chat-window-grid');
			terminalSash?.element.parentElement?.parentElement?.classList.add('ash-chat-window-terminal-split');
			// The terminal shares the stacked split but is outside the chat/editor body.
			chat.element.classList.add('ash-chat-window-body');
			main.element.classList.add('ash-chat-window-body');
			if (this.stacked && bodySash) {
				bodySash.element.setAttribute('aria-label',
					localize({ bundle: 'ash.workbench', key: 'chatWindow.conversationSash' }, 'Resize Chat'));
				this.topology.add(bodySash.onDidEnd(() => {
					if (!this.canToggleConversation) return;
					const size = grid.getViewSize(chat).height;
					this.setInputOnly(decideStackedChatInputOnly(size, this.collapsedHeight, this.inputOnly));
					this.fitComposer();
				}));
				this.topology.add(bodySash.onDidReset(() => this.toggleConversation()));
			}
			return {
				element: grid.element,
				onDidChange: grid.onDidChange,
				get minimumWidth() { return grid.minimumWidth; },
				get minimumHeight() { return grid.minimumHeight; },
				maximumWidth: Infinity, maximumHeight: Infinity,
				priority: LayoutPriority.High,
				layout: (width, height) => {
					this.dimension = { width, height };
					grid.layout(width, height);
				},
				setBoundarySashes: sashes => { grid.boundarySashes = sashes; },
				toJSON: () => grid.serialize(),
			};
		});
		this.updateConversation();
		this.fitComposer();
	}
}
