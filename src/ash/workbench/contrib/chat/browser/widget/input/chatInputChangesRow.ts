import './media/chatInputChangesRow.css';
import { h } from '../../../../../../base/browser/dom.js';
import { Action } from '../../../../../../base/common/actions.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { localize } from '../../../../../../nls.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ChatChangesPillActionViewItem, chatChangesStatsEqual, EMPTY_CHAT_CHANGES_STATS, type IChatChangesStats } from '../../../../../browser/chatChangesPill.js';
import type { ChatChangesStatistics } from './chatInput.js';
import { chatInputStackSlotClass, ChatInputStackSlot, setChatInputStackSlot } from './chatInputStack.js';

/** Hosts the input's review actions and polls the workspace only while New Chat is visible. */
export class ChatInputChangesRow extends Disposable {
	readonly domNode: HTMLDivElement;
	/** Mount point for change review actions alongside the summary. */
	readonly actionsDomNode: HTMLDivElement;
	readonly summaryVisible = observableValue(this, false);
	private readonly action: Action;
	private readonly pill: ChatChangesPillActionViewItem;
	private readonly statistics = observableValue(this, EMPTY_CHAT_CHANGES_STATS);
	private scope: 'workspace' | 'conversation' | undefined;
	private enabled = false;
	private visible = true;
	private generation = 0;
	private readonly refresh = this._register(new RunOnceScheduler(() => void this.loadWorkspace(), 5000));

	constructor(
		container: HTMLElement,
		openChanges: () => void,
		private readonly focusInput: () => void,
		private readonly readWorkspace: (() => Promise<ChatChangesStatistics | undefined>) | undefined,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this.domNode = h(container.ownerDocument, 'div', { className: `ash-chat-input-changes ${chatInputStackSlotClass}` });
		this.actionsDomNode = h(container.ownerDocument, 'div', { className: 'ash-chat-changes-actions' });
		this.domNode.append(this.actionsDomNode);
		this.domNode.hidden = true;
		container.append(this.domNode);
		this._register(toDisposable(() => {
			setChatInputStackSlot(this.domNode, ChatInputStackSlot.Empty);
			this.domNode.remove();
		}));
		this.action = this._register(new Action('chatInputPills.changes', '', undefined, false, openChanges));
		this.pill = this._register(instantiationService.createInstance(ChatChangesPillActionViewItem, this.action, {}, this.statistics));
		this.pill.render(this.actionsDomNode);
		this.pill.hidden = true;
		const observer = new container.ownerDocument.defaultView!.MutationObserver(() => this.updateRowVisibility());
		observer.observe(this.domNode, { childList: true, subtree: true, attributeFilter: ['hidden'] });
		this._register(toDisposable(() => observer.disconnect()));
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.generation++;
		this.refresh.cancel();
		if (visible && this.scope === 'workspace') this.refresh.schedule(0);
	}

	render(statistics: ChatChangesStatistics | undefined, enabled: boolean, scope: 'workspace' | 'conversation' = 'conversation', error?: string): void {
		this.enabled = enabled;
		if (scope !== this.scope) {
			this.generation++;
			this.scope = scope;
			this.action.label = scope === 'workspace'
				? localize('chat.changes.openWorkspace', 'Open Workspace Changes')
				: localize('chat.changes.openConversation', 'Open Session Changes');
			this.statistics.set(EMPTY_CHAT_CHANGES_STATS);
			this.refresh.cancel();
			if (scope === 'workspace' && this.visible) this.refresh.schedule(0);
		}
		if (scope === 'conversation') this.updateStatistics(error ? undefined : statistics);
		else this.updateSummaryVisibility();
	}

	private async loadWorkspace(): Promise<void> {
		if (!this.readWorkspace || !this.visible || this.scope !== 'workspace') return;
		const generation = this.generation;
		let statistics: ChatChangesStatistics | undefined;
		try {
			statistics = await this.readWorkspace();
		} catch {
			// Hide an unavailable summary until the next poll succeeds.
		}
		if (this.isDisposed || generation !== this.generation) return;
		this.updateStatistics(statistics);
		this.refresh.schedule();
	}

	private updateStatistics(statistics: ChatChangesStatistics | undefined): void {
		const next: IChatChangesStats = statistics && statistics.files > 0
			? { files: statistics.files, insertions: statistics.additions, deletions: statistics.deletions, partial: statistics.partial }
			: EMPTY_CHAT_CHANGES_STATS;
		if (!chatChangesStatsEqual(this.statistics.get(), next)) this.statistics.set(next);
		this.updateSummaryVisibility();
	}

	private updateSummaryVisibility(): void {
		const visible = this.enabled && this.statistics.get().files > 0;
		if (visible === this.summaryVisible.get()) return;
		if (!visible && this.pill.isFocused()) this.focusInput();
		this.pill.hidden = !visible;
		this.action.enabled = visible;
		this.summaryVisible.set(visible);
		this.updateRowVisibility();
	}

	private updateRowVisibility(): void {
		const hidden = !this.domNode.querySelector('button:not([hidden])');
		if (this.domNode.hidden === hidden) return;
		this.domNode.hidden = hidden;
		setChatInputStackSlot(this.domNode, hidden ? ChatInputStackSlot.Empty : ChatInputStackSlot.Standalone);
	}
}
