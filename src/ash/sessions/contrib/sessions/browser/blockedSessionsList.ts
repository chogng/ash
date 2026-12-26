import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment, ContextViewFocusRestore, type IContextViewProvider } from '../../../../base/browser/ui/contextview/contextview.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import { SessionsFlatList } from '../../../../workbench/contrib/sessions/browser/views/sessionsFlatList.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import type { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { BlockedSessionReason, type IBlockedSessionsIndicatorService, type IBlockedSession } from '../../../../workbench/contrib/sessions/browser/blockedSessions.js';
import type { BlockedSessionsCIFixModel } from './blockedSessionsCIFixModel.js';
import { Severity, type INotificationService } from '../../../../platform/notification/common/notification.js';
import './media/blockedSessionsList.css';

export function showBlockedSessionsList(
	contextViews: IContextViewProvider,
	navigation: IChatSessionNavigationService,
	indicator: IBlockedSessionsIndicatorService,
	fixes: BlockedSessionsCIFixModel | undefined,
	notifications: INotificationService,
	anchor: HTMLElement,
	showAll: () => void,
	instantiation: IInstantiationService,
): IDisposable {
	const lifetime = new DisposableStore();
	const document = anchor.ownerDocument;
	const label = localize('sessions.blocked.list', 'Sessions requiring attention');
	const panel = h(document, 'div', { className: 'ash-blocked-sessions', attributes: { role: 'dialog', 'aria-label': label } });
	const header = h(document, 'div', { className: 'ash-blocked-header' }, h(document, 'strong', {}, label));
	const results = h(document, 'div', { className: 'ash-blocked-results' });
	const empty = h(document, 'div', { className: 'ash-blocked-empty', attributes: { role: 'status' } }, localize('sessions.list.noResults', 'No matching sessions'));
	panel.append(header);
	const search = lifetime.add(new SessionsSearchBox(panel, localize('sessions.list.search', 'Search sessions'), { variant: 'embedded' }));
	panel.append(results, empty);
	const query = observableValue('blockedSessionsQuery', '');
	lifetime.add(search.onDidChange(() => query.set(search.value.trim().toLocaleLowerCase(), undefined)));
	const ignoreWithUndo = (items: readonly IBlockedSession[]): void => {
		const undo = indicator.ignore(items);
		if (!undo) return;
		notifications.notify({
			severity: Severity.Info,
			message: items.length === 1
				? localize('sessions.blocked.ignoredOne', 'Ignored 1 session alert.')
				: localize('sessions.blocked.ignoredMany', 'Ignored {0} session alerts.', items.length),
			actions: {
				primary: [{
					id: 'sessions.blocked.undoIgnore',
					label: localize('sessions.blocked.undoIgnore', 'Undo'),
					tooltip: '',
					enabled: true,
					run: async () => undo(),
				}],
			},
		});
	};
	const action = (label: string, icon: typeof Lxicon.close, onClick: () => void) => lifetime.add(new Button(header, {
		...defaultButtonStyles, label, title: label, icon, iconOnly: true, presentation: 'secondary', size: 'small', onClick,
	}));
	action(localize('sessions.blocked.showAll', 'Show All Sessions'), Lxicon.listUnordered, () => {
		contextViews.hide();
		showAll();
	});
	const canFix = (item: IBlockedSession) => item.checks?.some(request => request.headCommit) === true;
	const fix = (items: readonly IBlockedSession[]) => {
		if (!fixes) return;
		contextViews.hide();
		void fixes.fixAll(items, item => indicator.blockedSessions.get().some(current =>
			current.session.sessionId === item.session.sessionId && current.threadId === item.threadId && current.occurrenceId === item.occurrenceId))
			.catch(error => notifications.error(error));
	};
	const fixAll = fixes && action(localize('sessions.blocked.fixAll', 'Ask agents to fix failing checks'), Lxicon.sparkle, () => fix(indicator.blockedSessions.get()));
	action(localize('sessions.blocked.ignoreAll', 'Ignore all current alerts'), Lxicon.clearAll, () => ignoreWithUndo(indicator.blockedSessions.get()));

	type Row = IBlockedSession & { title: string; description: string };
	const ignore = localize('sessions.blocked.ignore', 'Ignore this alert');
	const list = lifetime.add(new SessionsFlatList<Row>(results, {
		ariaLabel: label,
		details: {
			instantiation, showSessionHover: true,
			target: item => ({ session: item.session, threadId: item.threadId, needsInput: item.reason === BlockedSessionReason.NeedsInput }),
		},
		getId: item => item.session.sessionId,
		createRow: (document, store, current) => {
			const content = h(document, 'div', { className: 'ash-blocked-row' }, h(document, 'span'), h(document, 'small'));
			if (fixes) {
				const label = localize('sessions.blocked.fixOne', 'Ask agent to fix failing checks in this session');
				const repair = store.add(new Button(content, {
					...defaultButtonStyles, label, title: label, icon: Lxicon.sparkle, iconOnly: true, size: 'small', presentation: 'secondary',
					onClick: event => {
						event.stopPropagation();
						fix([current()]);
					},
				}));
				repair.element.classList.add('ash-blocked-fix');
			}
			store.add(new Button(content, {
				...defaultButtonStyles, label: ignore, title: ignore, icon: Lxicon.close, iconOnly: true, size: 'small', presentation: 'secondary',
				onClick: event => {
					event.stopPropagation();
					list.focusSession(current());
					ignoreWithUndo([current()]);
				},
			}));
			store.add(addDisposableListener(content, 'keydown', event => event.stopPropagation()));
			return content;
		},
		updateRow: (element, item) => {
			const repair = element.querySelector<HTMLElement>('.ash-blocked-fix');
			if (repair) repair.hidden = !canFix(item);
			element.firstElementChild!.textContent = item.title;
			element.querySelector('small')!.textContent = item.description;
			element.ariaLabel = item.title + ' · ' + item.description;
		},
		onOpen: ({ session, threadId }, sideBySide) => {
			contextViews.hide();
			const opening = sideBySide && navigation.openSideConversation
				? navigation.openSideConversation(session.sessionId, threadId)
				: navigation.openConversation(session.sessionId, threadId);
			void opening.catch(onUnexpectedError);
		},
	}));
	search.inputElement.setAttribute('aria-controls', list.element.id);
	list.element.setAttribute('aria-keyshortcuts', 'Delete');
	lifetime.add(addDisposableListener(list.element, 'keydown', (event: KeyboardEvent) => {
		if (event.target !== list.element || event.isComposing || event.defaultPrevented) return;
		const item = list.getFocusedSession();
		if (event.key === 'ArrowUp' && list.isFirstFocused()) {
			event.preventDefault();
			event.stopPropagation();
			search.focus();
		} else if (event.key === 'Delete' && item) {
			event.preventDefault();
			event.stopPropagation();
			ignoreWithUndo([item]);
		}
	}, true));
	lifetime.add(addDisposableListener(search.inputElement, 'keydown', (event: KeyboardEvent) => {
		if (event.isComposing || event.defaultPrevented || list.element.hidden) return;
		if (event.key === 'ArrowDown' || event.key === 'Enter') {
			event.preventDefault();
			event.stopPropagation();
			list.focus();
			if (event.key === 'Enter') list.accept(event);
		}
	}));

	let visible = false;
	lifetime.add(toDisposable(() => {
		if (visible) contextViews.hide();
	}));
	lifetime.add(autorun(reader => {
		const blocked = indicator.blockedSessions.read(reader);
		if (!blocked.length) {
			if (visible) contextViews.hide();
			return;
		}
		if (fixAll) fixAll.element.hidden = !blocked.some(canFix);
		const filter = query.read(reader);
		const rows = blocked.map(item => {
			const title = item.session.title.read(reader) || localize('sessions.list.untitled', 'Untitled Session');
			const reason = item.reason === BlockedSessionReason.NeedsInput ? localize('sessions.management.needsInput', 'Needs input') : localize('sessions.blocked.failingChecks', 'Failing checks');
			const description = [reason, item.session.providerLabel.read(reader)].filter(Boolean).join(' · ');
			return { ...item, title, description };
		}).filter(item => !filter || (item.title + ' ' + item.description).toLocaleLowerCase().includes(filter));
		if (!rows.length && document.activeElement === list.element) search.focus();
		list.setSessions(rows);
		list.element.hidden = !rows.length;
		empty.hidden = !!rows.length;
		if (visible) contextViews.layout();
	}));
	visible = contextViews.show({
		anchor, content: panel, presentation: 'menu', gap: 4, anchorAlignment: AnchorAlignment.Center,
		focusRestore: ContextViewFocusRestore.Previous,
		onEscape: () => {
			if (!search.value) return false;
			search.value = '';
			search.focus();
			return true;
		},
		onHide: () => {
			visible = false;
			anchor.removeAttribute('aria-expanded');
			lifetime.dispose();
		},
	});
	if (visible) {
		anchor.setAttribute('aria-expanded', 'true');
		search.focus();
	} else lifetime.dispose();
	return lifetime;
}
