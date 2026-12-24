import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, observableSignalFromEvent, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import type { IBotItemAction } from './botActions.js';
import { DiscussionTree, type DiscussionItem } from './botList.js';
import { IDiscussions, type Discussions } from './discussions.js';

export class ContactsList extends Disposable {
	private readonly search: SessionsSearchBox;
	private readonly query = observableValue(this, '');
	constructor(
		container: HTMLElement, visible: IObservable<boolean>,
		runItemAction: (id: string, action: IBotItemAction, restoreFocus: () => void) => Promise<void>,
		@IDiscussions discussions: Discussions,
		@IInstantiationService instantiation: IInstantiationService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		const bots = discussions.roles;
		const document = container.ownerDocument;
		const list = h(document, 'div', { className: 'ash-discussion-list' });
		container.append(list);
		const searchLabel = localize('sessions.discussions.search', 'Search members or Bots');
		const search = this.search = this._register(new SessionsSearchBox(list, searchLabel));
		const query = this.query;
		this._register(addDisposableListener(search.inputElement, 'input', () => query.set(search.value.trim().toLocaleLowerCase(), undefined)));
		const open = (row: DiscussionItem) => {
			if (row.member) void discussions.openDirect(row.member).catch(error => notifications.error(toErrorMessage(error)));
			else discussions.open(row.id);
		};
		const first = this._register(instantiation.createInstance(DiscussionTree, list, visible, open, runItemAction));
		const second = this._register(instantiation.createInstance(DiscussionTree, list, visible, open, runItemAction));
		const empty = h(document, 'p', { className: 'ash-discussion-empty', attributes: { role: 'status' } });
		list.append(empty);
		let firstVisible = first;
		this._register(addDisposableListener(search.inputElement, 'keydown', event => {
			if (event.isComposing) return;
			if (event.key === 'ArrowDown' && empty.hidden) { event.preventDefault(); firstVisible.focus(); }
			if (event.key === 'Escape' && search.value) {
				event.preventDefault();
				event.stopPropagation();
				search.value = '';
				query.set('', undefined);
			}
		}));
		const changed = observableSignalFromEvent(this, discussions.onDidChange);
		this._register(autorun(reader => {
			if (!visible.read(reader)) return;
			changed.read(reader);
			const active = discussions.active.read(reader);
			const entries = bots.entries.read(reader);
			const space = discussions.channels?.space;
			const label = localize('sessions.discussions.bots', 'Bots');
			const botRows = entries.map(bot => ({
				id: bot.id, label: bot.title, icon: bot.icon, avatar: bots.readAvatar(bot.id, reader) ?? bot.avatar,
			}));
			const filter = query.read(reader);
			const matches = (name: string) => name.toLocaleLowerCase().includes(filter);
			const roles = botRows.filter((row, index) => matches(row.label) || matches(entries[index].agent.name));
			const people = space?.members.filter(m => m.id !== space.memberId && matches(m.name)).map(m => ({
				id: 'member:' + m.id, member: m.id, label: m.name, icon: Lxicon.account,
			})) ?? [];
			first.setItems(label, roles, active ?? '');
			const room = active && discussions.find(active);
			const member = room && room.direct && room.memberIds?.find(id => id !== space?.memberId);
			second.setItems(localize('sessions.discussions.people', 'Space Members'), people, member ? 'member:' + member : '');
			firstVisible = roles.length ? first : second;
			empty.hidden = !!(roles.length || people.length);
			empty.textContent = filter ? localize('sessions.discussions.noContacts', 'No matching contacts.') : localize('sessions.discussions.emptyContacts', 'Create a Bot or connect a discussion space.');
		}));
	}

	focusSearch(): void { this.search.focus(); }
}
