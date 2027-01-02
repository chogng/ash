import { Event } from '../../../../base/common/event.js';
import { localize } from '../../../../nls.js';
import type { ChatSessionArchiveActionWording } from '../../../../platform/chat/common/sessionArchiveActions.js';
import { type INotificationHandle, type INotificationService, Severity } from '../../../../platform/notification/common/notification.js';

type Undo = () => void | Promise<void>;
type UndoKind = 'filters' | 'group' | ChatSessionArchiveActionWording;

interface IBatch {
	readonly kind: UndoKind;
	readonly changes: Undo[];
	readonly handle: INotificationHandle;
	running: boolean;
}

/** Shares one undo notification across the window's session lists. */
export class SessionsListUndoService {
	private current?: IBatch;

	show(notifications: INotificationService, kind: UndoKind, changes: readonly Undo[], message: (count: number) => string): void {
		if (!changes.length) return;
		const previous = this.current;
		// A toast that has moved into history must not silently join a later batch.
		const pending = previous?.kind === kind && previous.handle.visible && !previous.running
			? [...previous.changes, ...changes] : [...changes];
		previous?.handle.close();
		const batch: IBatch = {
			kind, changes: pending, running: false,
			handle: notifications.notify({
				severity: Severity.Info,
				message: message(pending.length),
				actions: {
					primary: [{
						id: 'sessions.list.undo', label: localize('sessions.list.undo', 'Undo'), tooltip: '', enabled: true, keepOpen: true,
						run: () => this.undo(batch),
					}],
				},
			}),
		};
		this.current = batch;
		Event.once(batch.handle.onDidClose)(() => {
			if (this.current === batch) this.current = undefined;
		});
	}

	private async undo(batch: IBatch): Promise<void> {
		if (batch.running || this.current !== batch) return;
		batch.running = true;
		try {
			while (batch.changes.length) {
				await batch.changes[batch.changes.length - 1]!();
				batch.changes.pop();
			}
			if (this.current === batch) batch.handle.close();
		} finally {
			batch.running = false;
		}
	}
}
