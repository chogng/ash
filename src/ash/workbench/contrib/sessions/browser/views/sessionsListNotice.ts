import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, type IObservable } from '../../../../../base/common/observable.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import type { ISessionsListNotice, SessionsListMode } from '../sessionsListModelService.js';

export class SessionsListNotice extends Disposable {
	constructor(container: HTMLElement, mode: SessionsListMode, notices: IObservable<readonly ISessionsListNotice[]>,
		notifications: INotificationService, restoreFocus: () => void) {
		super();
		const ownerDocument = container.ownerDocument;
		const active = derived(reader => notices.read(reader).find(value => !value.mode || value.mode === mode));
		const noticeView = this._register(new DisposableStore());
		let current: HTMLElement | undefined;
		this._register(autorun(reader => {
			if (current?.contains(ownerDocument.activeElement)) restoreFocus();
			noticeView.clear();
			current = undefined;
			const notice = active.read(reader);
			if (!notice) return;
			const region = h(ownerDocument, 'section', { className: 'ash-sessions-list-notice', attributes: { 'aria-label': notice.message } });
			const actions = h(ownerDocument, 'div');
			region.append(h(ownerDocument, 'p', {}, notice.message), actions);
			current = region;
			container.append(region);
			noticeView.add(toDisposable(() => region.remove()));
			for (const action of notice.actions) {
				const button = noticeView.add(new Button(actions, { ...defaultButtonStyles, label: action.label, size: 'small', presentation: 'secondary' }));
				noticeView.add(button.onDidClick(async () => {
					try { await action.run(); } catch (error) { notifications.error(toErrorMessage(error)); }
				}));
			}
			noticeView.add(addDisposableListener(region, 'keydown', event => {
				if (event.key === 'Escape') { event.stopPropagation(); notice.dismiss(); }
			}));
		}));
	}
}
