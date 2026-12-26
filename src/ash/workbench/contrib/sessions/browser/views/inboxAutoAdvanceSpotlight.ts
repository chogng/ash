import { h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { AnchorPosition, ContextViewFocusRestore } from '../../../../../base/browser/ui/contextview/contextview.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { ICommandService } from '../../../../../platform/commands/common/commands.js';
import type { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { type IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { SESSIONS_LIST_INBOX_AUTO_ADVANCE_SETTING } from '../../common/sessionConfig.js';
import '../media/inboxAutoAdvanceSpotlight.css';

export class InboxAutoAdvanceSpotlight {
	visible = false;

	constructor(private readonly contextViews: IContextViewService, private readonly commands: ICommandService, private readonly storage: IStorageService) { }

	show(inbox: HTMLElement, title: string, hasNext: boolean, reveal: () => HTMLElement | undefined, returnToSession: () => Promise<boolean>): void {
		const key = 'sessionsListControl.inboxAutoAdvanceExplained';
		if (this.storage.getBoolean(key, StorageScope.PROFILE, false)) return;
		const row = reveal();
		const anchor = row?.isConnected && row.getClientRects().length ? row : inbox;
		const heading = localize({ bundle: 'ash.sessions', key: 'sessions.inbox.advanced' }, 'Your session is here');
		const detail = hasNext
			? localize({ bundle: 'ash.sessions', key: 'sessions.inbox.openedNext' }, 'Inbox opened the next session. You can return to {0}.', title)
			: localize({ bundle: 'ash.sessions', key: 'sessions.inbox.noNext' }, 'There are no more sessions in this Inbox queue. You can return to {0}.', title);
		const document = anchor.ownerDocument;
		const panel = h(document, 'section', { className: 'ash-inbox-advance', attributes: { role: 'dialog', 'aria-label': heading } },
			h(document, 'strong', {}, heading), h(document, 'div', {}, detail));
		const controls = new DisposableStore();
		const action = (label: string, run?: () => Promise<unknown>) => controls.add(new Button(panel, {
			...defaultButtonStyles, label, size: 'small', presentation: 'secondary',
			onClick: () => {
				this.contextViews.hide();
				void run?.().catch(onUnexpectedError);
			},
		}));
		action(localize({ bundle: 'ash.sessions', key: 'sessions.inbox.return' }, 'Return to Session'), returnToSession);
		action(localize({ bundle: 'ash.sessions', key: 'sessions.inbox.changeAdvance' }, 'Change Auto-Advance'), () => this.commands.executeCommand('workbench.action.openSettings', '@id:' + SESSIONS_LIST_INBOX_AUTO_ADVANCE_SETTING));
		const dismiss = action(localize({ bundle: 'ash.sessions', key: 'sessions.inbox.gotIt' }, 'Got It'));
		if (this.contextViews.show({
			anchor, content: panel, presentation: 'dialog', anchorPosition: AnchorPosition.Above,
			focusRestore: ContextViewFocusRestore.Previous, onHide: () => {
				this.visible = false;
				controls.dispose();
			}
		})) {
			this.visible = true;
			this.storage.store(key, true, StorageScope.PROFILE, StorageTarget.USER);
			dismiss.focus();
		} else controls.dispose();
	}
}
