import { activityIcon } from './chatToolGroupSummary.js';
import { bindChatDisclosure, setChatDisclosureExpanded } from './chatDisclosure.js';
import { addDisposableListener, h } from '../../../../../../base/browser/dom.js';
import { appendIcon } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable, DisposableMap, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../../base/common/objects.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import type { IChatListItem, IChatToolGroup } from '../../../common/model/chatViewModel.js';
import { ChatVirtualRows } from '../chatVirtualRows.js';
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
	private readonly icon: HTMLElement;
	private readonly body: HTMLElement;
	private readonly card: HTMLButtonElement;
	private readonly parts = this._register(new DisposableMap<string, ChatToolInvocationPart>());
	private readonly height = this._register(new Emitter<void>());
	readonly onDidChangeHeight = this.height.event;
	private visible = true;
	private single = false;
	private windowRows = false;
	private canRestoreCommands = false;
	private scrollTop = 0;
	private panelHeight = 0;
	private virtualRows?: ChatVirtualRows<GroupCall>;
	private observer?: ResizeObserver;
	private readonly accessibilityChanges = this._register(new MutableDisposable());
	private readonly saved = new Map<string, ChatToolDisclosureState>();

	constructor(document: Document, private item: IChatListItem, private readonly openLink: ((href: string) => void) | undefined,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICommandService commands: ICommandService,
		@INotificationService notifications: INotificationService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
	) {
		super();
		this.icon = h(document, 'span', { className: 'ash-chat-tool-status-icon', attributes: { 'aria-hidden': 'true' } });
		this.label = h(document, 'span', { className: 'ash-chat-activity-title' });
		this.summary = h(document, 'summary', { attributes: { 'aria-live': 'polite' } }, this.label);
		this.body = h(document, 'div', { className: 'ash-chat-tool-rows' });
		this.disclosure = h(document, 'details', {}, this.summary, this.body);
		this.card = h(document, 'button', { className: 'ash-chat-created-artifact', attributes: { type: 'button' } });
		this.domNode = h(document, 'div', { className: 'ash-chat-tool-group' }, this.disclosure, this.card);
		this._register(addDisposableListener(this.card, 'click', () => {
			const card = this.item.toolGroup?.card;
			if (card) void commands.executeCommand(card.command, ...card.args).catch(error => notifications.error(error));
		}));
		this._register(addDisposableListener(this.body, 'scroll', () => {
			if (!this.disclosure.open || this.scrollTop === this.body.scrollTop) return;
			this.scrollTop = this.body.scrollTop;
			if (this.virtualRows && !this.accessibility.isScreenReaderOptimized()) this.renderCalls(true);
		}));
		// A held Tab key can outrun the browser's next scroll event. Mount the
		// neighbor before the browser resolves its native sequential focus target.
		this._register(addDisposableListener<KeyboardEvent>(this.body, 'keydown', event => {
			if (!this.virtualRows || event.key !== 'Tab') return;
			const row = document.activeElement?.closest('[data-tool-call-id]');
			const next = event.shiftKey ? row?.previousElementSibling : row?.nextElementSibling;
			if (next?.getAttribute('aria-hidden') === 'true') {
				this.scrollTop = this.body.scrollTop;
				this.renderCalls(true);
			}
		}));
		this._register(toDisposable(() => this.observer?.disconnect()));
		bindChatDisclosure(this._store, this.disclosure, () => {
			this.renderCalls();
			this.height.fire();
		});
		this._register(toDisposable(() => this.domNode.remove()));
		this.render(item);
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
			scrollTop: this.scrollTop, heights: this.virtualRows?.measurements,
		};
	}

	restoreDisclosure(state: ChatToolGroupDisclosure): void {
		this.saved.clear();
		for (const [id, disclosure] of state.calls) this.saved.set(id, disclosure);
		this.scrollTop = state.scrollTop ?? 0;
		if (state.heights?.length) this.virtualRows?.setItems(this.item.toolGroup!.calls, state.heights);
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
		this.domNode.classList.toggle('activity', !!item.toolGroup?.activity);
		this.windowRows = !single && (!!item.toolGroup?.activity || calls.some(tool => tool.call.binding?.activity?.type === 'command'));
		// The transcript already pins focus and selections. Completed command groups
		// can restore their disclosures and scroll offsets, but not a live output pager.
		this.canRestoreCommands = this.windowRows && !item.transient && calls.every(tool =>
			tool.call.binding?.activity?.type === 'command' && tool.result && !tool.result.outputPreview);
		this.body.classList.toggle('ash-chat-disclosure-scroll', this.windowRows);
		if (this.windowRows && calls.length >= virtualizeCommandsFrom && this.body.ownerDocument.defaultView?.ResizeObserver) {
			// One summary line with padding and separator until measured.
			this.virtualRows ??= new ChatVirtualRows<GroupCall>(item => item.call.toolCallId, () => 38);
		} else {
			this.virtualRows?.clearWindow();
			this.virtualRows = undefined;
			this.accessibilityChanges.clear();
			this.observer?.disconnect();
		}
		// A never-opened group can grow without indexing every intermediate snapshot.
		const rows = this.virtualRows;
		if (rows?.count || this.parts.size || this.saved.size) {
			rows?.setItems(calls);
			const ids = rows ?? new Set(calls.map(tool => tool.call.toolCallId));
			for (const id of this.saved.keys()) if (!ids.has(id)) this.saved.delete(id);
			for (const id of this.parts.keys()) if (!ids.has(id)) this.removePart(id);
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
		if (item.toolGroup?.activity && !this.icon.parentNode) this.summary.prepend(this.icon);
		if (!item.toolGroup?.activity) this.icon.remove();
		const icon = activityIcon(calls.find(call => !call.result && !call.stopped) ?? calls[calls.length - 1]);
		if (item.toolGroup?.activity && this.icon.dataset.icon !== icon.id) {
			this.icon.dataset.icon = icon.id;
			this.icon.replaceChildren();
			appendIcon(icon, this.icon);
		}
		const card = item.toolGroup?.card;
		this.card.hidden = !card;
		if (card) {
			const doc = this.domNode.ownerDocument;
			const icon = h(doc, 'span', { attributes: { 'aria-hidden': 'true' } });
			appendIcon(card.icon, icon);
			this.card.replaceChildren(icon, h(doc, 'span', {}, card.title), h(doc, 'span', {}, card.detail));
		}
		if (open === undefined || !setChatDisclosureExpanded(this.disclosure, open)) this.renderCalls();
	}

	private removePart(id: string): void {
		const part = this.parts.get(id);
		if (part) this.observer?.unobserve(part.domNode);
		this.parts.deleteAndDispose(id);
	}

	private releaseRows(keep?: ReadonlySet<string>): void {
		// Snapshot all scroll positions before any disposal mutates layout. Never
		// restore an untouched collapsed summary over a newly reported failure.
		const retired: string[] = [];
		for (const [id, part] of this.parts) {
			if (keep?.has(id)) continue;
			const state = part.disclosureState;
			if (state.userInteracted || state.open) this.saved.set(id, state);
			else this.saved.delete(id);
			retired.push(id);
		}
		if (keep) {
			for (const id of retired) this.removePart(id);
		} else {
			this.accessibilityChanges.clear();
			this.observer?.disconnect();
			this.parts.clearAndDisposeAll();
			this.body.replaceChildren();
			this.virtualRows?.clearWindow();
			this.disclosure.toggleAttribute('data-rows-released', true);
		}
	}

	private pinnedCalls(rows: ChatVirtualRows<GroupCall>): Set<number> {
		const pinned = new Set<number>();
		// Reading the selection can force layout just after opening the panel.
		// With no mounted calls there is no focus or selection to preserve.
		if (!this.parts.size) return pinned;
		const doc = this.body.ownerDocument;
		const selection = doc.getSelection();
		const active = doc.activeElement;
		if (!this.body.contains(active) && (!selection || selection.isCollapsed)) return pinned;
		for (const [id, part] of this.parts) {
			if (!part.domNode.contains(active) && (!selection || selection.isCollapsed || !selection.containsNode(part.domNode, true))) continue;
			const index = rows.indexOf(id);
			if (index === undefined) continue;
			// Native Tab needs adjacent targets even when focus is outside the window.
			if (index > 0) pinned.add(index - 1);
			pinned.add(index);
			if (index + 1 < rows.count) pinned.add(index + 1);
		}
		return pinned;
	}

	private measureRows(entries: readonly ResizeObserverEntry[]): void {
		const rows = this.virtualRows;
		if (!rows || !this.disclosure.open) return;
		const measured: { id: string; height: number; }[] = [];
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
			if (id && height) measured.push({ id, height });
		}
		// Retain offscreen estimates across resizes to preserve the restored scroll position.
		if (rows.measure(undefined, measured) || resized) this.renderCalls(true);
	}

	private renderCalls(viewportOnly = false): void {
		if (!this.disclosure.open && this.windowRows) {
			if (this.parts.size || this.body.firstChild) {
				this.scrollTop = this.body.scrollTop;
				this.releaseRows();
			}
			return;
		}
		const calls = this.item.toolGroup!.calls;
		if (this.virtualRows && !this.accessibilityChanges.value) {
			this.accessibilityChanges.value = this.accessibility.onDidChangeScreenReaderOptimized(() => this.renderCalls());
		}
		const rows = this.virtualRows && !this.accessibility.isScreenReaderOptimized() ? this.virtualRows : undefined;
		const restore = !this.parts.size && this.disclosure.open;
		let entries: readonly (GroupCall | HTMLDivElement)[] = calls;
		if (rows) {
			if (!rows.count) rows.setItems(calls);
			const win = this.body.ownerDocument.defaultView!;
			const height = this.panelHeight || win.innerHeight / 2;
			// At the top, one neighbor is enough for keyboard navigation. Start
			// buffering half a panel only when the user scrolls beyond the top.
			const overscan = restore || this.scrollTop === 0 ? 0 : height / 2;
			const window = rows.windowAt(this.scrollTop, height, overscan, restore ? 0 : 1);
			const slice = rows.render(this.body.ownerDocument, window, this.pinnedCalls(rows), viewportOnly);
			if (!slice) return;
			entries = slice;
			this.observer ??= new win.ResizeObserver(entries => this.measureRows(entries));
			this.observer.observe(this.body);
			this.releaseRows(new Set(entries.flatMap(entry => 'call' in entry ? [entry.call.toolCallId] : [])));
		} else {
			this.observer?.disconnect();
			this.virtualRows?.clearWindow();
		}

		this.disclosure.removeAttribute('data-rows-released');
		let next = this.body.firstChild;
		const append = (element: HTMLElement) => {
			if (next !== element) this.body.insertBefore(element, next);
			next = element.nextSibling;
		};
		for (const call of entries) {
			if (!('call' in call)) {
				append(call);
				continue;
			}
			const id = call.call.toolCallId;
			let part = this.parts.get(id);
			if (!part && !this.disclosure.open) continue;
			const created = !part;
			if (!part) {
				part = this.parts.set(id, this.instantiation.createInstance(ChatToolInvocationPart, this.body.ownerDocument, call, call.attachmentSource, undefined));
				part.onDidChangeHeight(() => this.height.fire());
			} else if (!viewportOnly && !part.hasSameContent({ ...this.item, toolInvocation: call })) {
				part.render(call, call.attachmentSource);
			}
			append(part.domNode);
			if (created) {
				const saved = this.saved.get(id);
				if (saved) part.restoreDisclosure(saved);
			}
			if (created || !viewportOnly) {
				part.setFileLink(this.item.fileReferenceDirectory, this.openLink);
				part.setVisible(this.visible && this.disclosure.open);
				if (rows) this.observer?.observe(part.domNode, { box: 'border-box' });
			}
		}
		if (restore && this.scrollTop) this.body.scrollTop = this.scrollTop;
	}

	hasSameContent(other: IChatListItem): boolean { return equals(this.item.toolGroup, other.toolGroup); }
}
