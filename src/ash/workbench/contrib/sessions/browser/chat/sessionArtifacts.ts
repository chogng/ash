import { equals } from '../../../../../base/common/arrays.js';
import { h } from '../../../../../base/browser/dom.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { ActionWidgetDropdown } from '../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { SessionArtifactType } from '../../../../../platform/agentHost/common/sessionArtifacts.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { chatPillButtonClassName, chatPillsRowClassName } from '../../../../browser/chatPills.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import type { ISession, ThreadId } from '../../../../services/sessions/common/session.js';
import type { ChatWidget } from '../../../chat/browser/widget/chatWidget.js';
import { chatInputStackSlotClass, ChatInputStackSlot, setChatInputStackSlot } from '../../../chat/browser/widget/input/chatInputStack.js';
import type { Event } from '../../../../../base/common/event.js';

interface ArtifactEntry {
	readonly id: string;
	readonly label: string;
	readonly type: SessionArtifactType;
	readonly target: string;
}

interface ArtifactPresentation {
	readonly sessionId: string | undefined;
	readonly threadId: ThreadId | undefined;
	readonly entries: readonly ArtifactEntry[];
}

/** Opens the current thread's provider-owned artifacts from the Chat input. */
export class SessionArtifacts extends Disposable {
	private readonly row: HTMLElement;
	private readonly dropdown: ActionWidgetDropdown;
	private presentation: ArtifactPresentation | undefined;

	constructor(
		private readonly host: Pick<ChatWidget, 'input' | 'visible' | 'onDidChangeVisibility'>,
		private readonly source: { readonly session: ISession | undefined; readonly threadId: ThreadId | undefined; readonly onDidChange: Event<void>; },
		@IActionWidgetService actionWidgets: IActionWidgetService,
		@IEditorService private readonly editors: IEditorService,
		@IOpenerService private readonly opener: IOpenerService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		const { input } = host;
		const label = localize('chat.sessionArtifacts.label', 'Session artifacts');
		this.row = h(input.element.ownerDocument, 'div', {
			className: `ash-session-artifacts ${chatPillsRowClassName} ${chatInputStackSlotClass}`,
			properties: { hidden: true },
		});
		input.element.insertBefore(this.row, input.composerForm ?? null);
		this._register(toDisposable(() => {
			setChatInputStackSlot(this.row, ChatInputStackSlot.Empty);
			this.row.remove();
		}));
		this.dropdown = this._register(new ActionWidgetDropdown(this.row, {
			label,
			ariaLabel: label,
			buttonOptions: { icon: Lxicon.artifacts },
			listOptions: { ariaLabel: label },
			tabLeavesPopup: true,
			actionProvider: {
				getActions: () => {
					const presentation = this.presentation;
					return presentation?.entries.map(entry => ({
						id: entry.id,
						label: entry.label,
						tooltip: '',
						enabled: true,
						run: () => this.open(entry, presentation),
					})) ?? [];
				},
			},
			onError: error => notifications.error(getErrorMessage(error)),
		}, actionWidgets));
		this.dropdown.element.classList.add(chatPillButtonClassName);
		this._register(source.onDidChange(() => this.refresh()));
		this._register(host.onDidChangeVisibility(() => this.refresh()));
		this.refresh();
	}

	private refresh(): void {
		const { session, threadId } = this.source;
		const entries: ArtifactEntry[] = [];
		if (this.host.visible && session && threadId) {
			const mainThread = session.chats.find(chat => chat.origin.type === 'root')?.threadId;
			for (const artifact of session.artifacts?.get() ?? []) {
				const target = artifact.uri ?? artifact.link;
				if (artifact.isArtifact && target && (artifact.chat ?? mainThread) === threadId) {
					entries.push({ id: artifact.id, label: artifact.label, type: artifact.type, target });
				}
			}
		}
		const previous = this.presentation;
		if (previous && previous.sessionId === session?.sessionId && previous.threadId === threadId
			&& equals(previous.entries, entries, (left, right) => left.id === right.id && left.label === right.label && left.type === right.type && left.target === right.target)) return;

		this.presentation = { sessionId: session?.sessionId, threadId, entries };
		this.dropdown.hide();
		const visible = entries.length > 0;
		const trigger = this.dropdown.element;
		if (!visible && this.host.visible && trigger.ownerDocument.activeElement === trigger) this.host.input.focus();
		this.row.hidden = !visible;
		setChatInputStackSlot(this.row, visible ? ChatInputStackSlot.Standalone : ChatInputStackSlot.Empty);
		if (visible) {
			const label = localize('chat.sessionArtifacts.count', 'Artifacts ({0})', entries.length);
			this.dropdown.setLabel(label);
			trigger.setAttribute('aria-label', label);
		}
	}

	private async open(entry: ArtifactEntry, presentation: ArtifactPresentation): Promise<void> {
		if (this.isDisposed || !this.host.visible || this.presentation !== presentation) return;
		const resource = URI.parse(entry.target, true);
		if (entry.type === SessionArtifactType.File) {
			await this.editors.openEditor({ resource }, { pinned: true });
			return;
		}
		const opened = await this.opener.open(resource, { fromUserGesture: true, allowCommands: false });
		if (!opened) throw new Error(localize('chat.sessionArtifacts.openFailed', 'Could not open {0}.', entry.label));
	}
}
