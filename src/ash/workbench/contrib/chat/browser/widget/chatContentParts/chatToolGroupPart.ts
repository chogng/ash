import { bindChatDisclosure, setChatDisclosureExpanded } from './chatDisclosure.js';
import { addDisposableListener, h } from '../../../../../../base/browser/dom.js';
import { AnchorPosition } from '../../../../../../base/browser/ui/contextview/contextview.js';
import { appendIcon } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../../base/common/objects.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { MenuWorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import type { IChatListItem, IChatToolGroup } from '../../../common/model/chatViewModel.js';
import type { ChatToolDisclosureState } from './toolInvocationParts/chatToolProgressPart.js';
import { ChatToolInvocationPart } from './toolInvocationParts/chatToolInvocationPart.js';

export interface ChatToolGroupDisclosure {
	readonly open: boolean;
	readonly scrollTop?: number;
	readonly heights?: readonly [string, number][];
	readonly calls: readonly [string, ChatToolDisclosureState][];
}

// The capped panel fits about a dozen collapsed summaries. Keep small groups native.
const virtualizeCommandsFrom = 32;
type GroupCall = IChatToolGroup['calls'][number];

/** Keep disclosure state by call id independently of the mounted window. */
export class ChatToolGroupPart extends Disposable {
	readonly domNode: HTMLElement;
	private readonly disclosure: HTMLDetailsElement;
	private readonly summary: HTMLElement;
	private readonly label: HTMLElement;
	private readonly body: HTMLDivElement;
	private readonly cardResources = this._register(new DisposableStore());
	private card?: { readonly data: NonNullable<IChatToolGroup['card']>; readonly open: HTMLButtonElement; readonly toolbar: MenuWorkbenchToolBar; };
	private readonly parts = this._register(new DisposableMap<string, ChatToolInvocationPart>());
	private readonly height = this._register(new Emitter<void>());
	readonly onDidChangeHeight = this.height.event;
	private visible = true;
	private single = false;
	private windowRows = false;
	private canRestoreCommands = false;
	private scrollTop = 0;
	private panelHeight = 0;
	private list?: WorkbenchList<GroupCall>;
	private virtualized = false;

	private readonly accessibilityChanges = this._register(new MutableDisposable());
	private readonly saved = new Map<string, ChatToolDisclosureState>();

	constructor(document: Document, private item: IChatListItem, private readonly openLink: ((href: string) => void) | undefined,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICommandService private readonly commands: ICommandService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@INotificationService private readonly notifications: INotificationService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
	) {
		super();
		this.label = h(document, 'span', { className: 'ash-chat-activity-title' });
		this.summary = h(document, 'summary', { attributes: { 'aria-live': 'polite' } }, this.label);
		this.body = h(document, 'div', { className: 'ash-chat-tool-rows' });
		this.disclosure = h(document, 'details', {}, this.summary, this.body);
		this.domNode = h(document, 'div', { className: 'ash-chat-tool-group' }, this.disclosure);
		bindChatDisclosure(this._store, this.disclosure, () => {
			this.renderCalls();
			this.height.fire();
		});
		this._register(toDisposable(() => this.domNode.remove()));
		this.render(item);
	}

	private getList(): WorkbenchList<GroupCall> {
		if (this.list) return this.list;
		const list = this.list = this._register(new WorkbenchList<GroupCall>('ChatToolGroup', this.body, {
			configurationService: this.configurationService,
			supportDynamicHeights: true, viewport: this.body, userSelection: true, focusNeighbors: 1,
			getId: item => item.call.toolCallId, getHeight: () => 38,
			onDidResize: entries => this.measureRows(entries),
			getScrollTop: () => this.scrollTop,
			overscan: () => this.parts.size && this.scrollTop ? (this.panelHeight || this.body.ownerDocument.defaultView!.innerHeight / 2) / 2 : 0,
			neighbors: () => this.parts.size ? 1 : 0,
			beforeRemove: ids => this.rememberCalls(ids),
			disposeItem: id => this.parts.deleteAndDispose(id),
			renderRow: (call, _index, { onScroll }) => {
				const id = call.call.toolCallId;
				let part = this.parts.get(id);
				if (!part && !this.disclosure.open) return undefined;
				const created = !part;
				if (!part) {
					part = this.parts.set(id, this.instantiation.createInstance(ChatToolInvocationPart, this.body.ownerDocument, call, call.attachmentSource, undefined));
					part.onDidChangeHeight(() => this.height.fire());
				} else if (!onScroll && !part.hasSameContent({ ...this.item, toolInvocation: call })) {
					part.render(call, call.attachmentSource);
				}
				if (created || !onScroll) {
					part.setFileLink(this.item.fileReferenceDirectory, this.openLink);
					part.setVisible(this.visible && this.disclosure.open);
				}
				return part.domNode;
			},
			onDidMount: call => {
				const id = call.call.toolCallId;
				const saved = this.saved.get(id);
				if (saved) this.parts.get(id)?.restoreDisclosure(saved);
			},
		}));
		this._register(list.onDidScroll(top => {
			if (!this.disclosure.open || this.scrollTop === top) return;
			this.scrollTop = top;
			if (this.virtualized && !this.accessibility.isScreenReaderOptimized()) this.renderCalls();
		}));
		return list;
	}

	attachReasoning(node: HTMLElement): void {
		this.body.after(node);
	}

	reveal(): void {
		setChatDisclosureExpanded(this.disclosure, true);
	}

	get expanded(): boolean { return this.disclosure.open; }

	get keepMounted(): boolean {
		if (this.item.transient) return true;
		if (!this.disclosure.open) return false;
		if (this.single) return !!this.parts.get(this.item.toolGroup!.calls[0].call.toolCallId)?.keepMounted;
		return !this.canRestoreCommands;
	}

	get disclosureState(): ChatToolGroupDisclosure {
		const calls = new Map(this.saved);
		for (const [id, part] of this.parts) calls.set(id, part.disclosureState);
		return {
			open: !this.single && this.disclosure.open, calls: [...calls],
			scrollTop: this.scrollTop, heights: this.virtualized ? this.list?.measurements : undefined,
		};
	}

	restoreDisclosure(state: ChatToolGroupDisclosure): void {
		this.saved.clear();
		for (const [id, disclosure] of state.calls) this.saved.set(id, disclosure);
		this.scrollTop = state.scrollTop ?? 0;
		if (this.virtualized && state.heights?.length) {
			const list = this.getList();
			list.items = this.item.toolGroup!.calls;
			list.measureRows(undefined, state.heights);
		}
		for (const [id, part] of this.parts) {
			const saved = this.saved.get(id);
			if (saved) part.restoreDisclosure(saved);
		}
		const open = this.single || state.open;
		if (this.disclosure.open === open || !setChatDisclosureExpanded(this.disclosure, open)) this.renderCalls();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		for (const [, part] of this.parts) part.setVisible(visible && this.disclosure.open);
	}

	render(item: IChatListItem): void {
		this.item = item;
		const { calls } = item.toolGroup!;
		const single = calls.length === 1 && !item.toolGroup?.activity;
		this.windowRows = !single && (!!item.toolGroup?.activity || calls.some(tool => tool.call.binding?.activity?.type === 'command'));
		// The transcript already pins focus and selections. Completed command groups
		// can restore their disclosures and scroll offsets, but not a live output pager.
		this.canRestoreCommands = this.windowRows && !item.transient && calls.every(tool =>
			tool.call.binding?.activity?.type === 'command' && tool.result && !tool.result.outputPreview);
		this.body.classList.toggle('ash-chat-disclosure-scroll', this.windowRows);
		this.virtualized = this.windowRows && calls.length >= virtualizeCommandsFrom && !!this.body.ownerDocument.defaultView?.ResizeObserver;
		if (!this.virtualized) this.accessibilityChanges.clear();
		// A never-opened group can grow without indexing every intermediate snapshot.
		if (this.list || this.saved.size) {
			const list = this.getList();
			list.splice(0, list.items.length, calls);
			for (const id of this.saved.keys()) if (list.indexOfId(id) < 0) this.saved.delete(id);
		}
		let open: boolean | undefined;
		if (single !== this.single) {
			// A lone call opens directly. Growing the group must not hide an inspected row.
			const inspecting = this.body.contains(this.body.ownerDocument.activeElement) || !!this.body.querySelector('.ash-chat-tool-invocation[open]');
			this.single = single;
			this.summary.hidden = single;
			this.domNode.classList.toggle('single', single);
			open = single || inspecting;
		}
		if (this.label.textContent !== item.text) this.label.textContent = item.text;
		this.renderCard(item.toolGroup?.card);
		if (open === undefined || !setChatDisclosureExpanded(this.disclosure, open)) this.renderCalls();
	}

	private renderCard(card: IChatToolGroup['card']): void {
		const previous = this.card?.data;
		if (previous && (!card || previous.toolbar !== card.toolbar || previous.command !== card.command || !equals(previous.args, card.args))) {
			this.cardResources.clear();
			this.card = undefined;
		}
		if (!card) return;
		const doc = this.domNode.ownerDocument;
		if (!this.card) {
			const open = h(doc, 'button', { className: 'ash-chat-created-artifact', attributes: { type: 'button' } });
			const row = h(doc, 'div', { className: 'ash-chat-created-artifact-row ash-action-row' }, open);
			this.domNode.append(row);
			this.cardResources.add(toDisposable(() => row.remove()));
			this.cardResources.add(addDisposableListener(open, 'click', () => {
				void this.commands.executeCommand(card.command, ...card.args).catch(error => this.notifications.error(error));
			}));
			const toolbar = this.cardResources.add(this.instantiation.createInstance(MenuWorkbenchToolBar, row, card.toolbar, {
				presentation: 'inline-action', hoverAnchorPosition: AnchorPosition.Above, menuOptions: { args: card.args },
			}));
			this.cardResources.add(toolbar.actionRunner.onDidRun(({ error }) => {
				if (error && !isCancellationError(error)) this.notifications.error(String(error));
			}));
			this.card = { data: card, open, toolbar };
		}
		this.card.toolbar.setAriaLabel(card.title);
		const icon = h(doc, 'span', { attributes: { 'aria-hidden': 'true' } });
		appendIcon(card.icon, icon);
		this.card.open.replaceChildren(icon, h(doc, 'span', {}, card.title), h(doc, 'span', {}, card.detail));
	}

	private rememberCalls(ids: Iterable<string>): void {
		// Read all scroll positions before disposal changes the native scroll range.
		for (const id of ids) {
			if (this.list && this.list.indexOfId(id) < 0) continue;
			const state = this.parts.get(id)?.disclosureState;
			if (state?.userInteracted || state?.open) this.saved.set(id, state);
			else this.saved.delete(id);
		}
	}

	private releaseRows(): void {
		this.accessibilityChanges.clear();
		this.list?.layout(0);
		this.disclosure.toggleAttribute('data-rows-released', true);
	}

	private measureRows(entries: readonly ResizeObserverEntry[]): void {
		const rows = this.list;
		if (!this.virtualized || !rows || !this.disclosure.open) return;
		const measured: [string, number][] = [];
		let resized = false;
		for (const entry of entries) {
			if (entry.target === this.body) {
				const height = entry.contentRect.height;
				if (height && this.panelHeight !== height) {
					this.panelHeight = height;
					resized = true;
				}
				continue;
			}
			const id = (entry.target as HTMLElement).dataset.toolCallId;
			const height = entry.borderBoxSize[0]?.blockSize;
			if (id && height) measured.push([id, height]);
		}
		// Retain offscreen estimates across resizes to preserve the restored scroll position.
		if (rows.measureRows(undefined, measured) || resized) this.renderCalls();
	}

	private renderCalls(): void {
		if (!this.disclosure.open && this.windowRows) {
			if (this.parts.size || this.body.firstChild) {
				this.scrollTop = this.body.scrollTop;
				this.releaseRows();
			}
			return;
		}
		const calls = this.item.toolGroup!.calls;
		if (this.virtualized && !this.accessibilityChanges.value) {
			this.accessibilityChanges.value = this.accessibility.onDidChangeScreenReaderOptimized(() => this.renderCalls());
		}
		if (!this.disclosure.open && !this.parts.size) return;
		const list = this.getList();
		list.items = calls;
		const virtualize = this.virtualized && !this.accessibility.isScreenReaderOptimized();
		const restore = !this.parts.size && this.disclosure.open;
		this.disclosure.removeAttribute('data-rows-released');
		const height = this.panelHeight || this.body.ownerDocument.defaultView!.innerHeight / 2;
		list.layout(virtualize ? height : Infinity);
		if (restore && this.scrollTop) list.scrollTop = this.scrollTop;
	}

	hasSameContent(other: IChatListItem): boolean { return equals(this.item.toolGroup, other.toolGroup); }
}
