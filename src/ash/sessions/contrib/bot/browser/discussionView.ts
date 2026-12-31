import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, autorunWithStore, type IObservable } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { isArchivedDirect, type ChannelMessage } from '../../../../platform/collab/common/channelService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { CollabViewPane } from '../../../../workbench/contrib/collab/browser/collabViewPane.js';
import { CHANNELS_VIEW_ID } from '../../../../workbench/contrib/collab/common/collab.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { renderBotAvatar } from './botAvatar.js';
import { IDiscussions, mentionedBots, type Discussion, type Discussions } from './discussions.js';
import { IDiscussionTurns, type DiscussionTurns } from './discussionTurns.js';

export class DiscussionView extends Disposable {
	private readonly poll = this._register(new RunOnceScheduler(() => void this.sync(), 2000));
	private readonly headerControls = this._register(new DisposableStore());
	private readonly jobControls = this._register(new DisposableStore());
	private readonly header: HTMLElement;
	private readonly log: HTMLElement;
	private readonly earlier: Button;
	private readonly jobs: HTMLElement;
	private readonly error: HTMLElement;
	private readonly syncError: HTMLElement;
	private readonly input: HTMLTextAreaElement;
	private readonly send: Button;
	private readonly mention: Button;
	private readonly task: Button;
	private readonly composer: HTMLElement;
	private messages: readonly ChannelMessage[] = [];
	private headerKey?: string;
	private reading = false;
	private sending = false;
	private ready = false;
	private retry?: { text: string; requestId: string; };

	constructor(
		private readonly root: HTMLElement, private readonly id: string, private readonly visible: IObservable<boolean>,
		@IDiscussions private readonly discussions: Discussions,
		@IDiscussionTurns private readonly turns: DiscussionTurns,
		@ICommandService private readonly commands: ICommandService,
		@IViewsService private readonly views: IViewsService,
		@ISessionsService private readonly sessions: ISessionsService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		const document = root.ownerDocument;
		const body = h(document, 'section', { className: 'ash-discussion' });
		this.header = h(document, 'header', { className: 'ash-discussion-header' });
		this.log = h(document, 'div', { className: 'ash-discussion-log', attributes: { role: 'log', 'aria-live': 'polite' }, properties: { tabIndex: 0 } });
		this.earlier = this.button(this.log, localize('sessions.discussions.earlier', 'Load earlier messages'), () => this.sync(true));
		this.earlier.element.hidden = true;
		this.jobs = h(document, 'div', { className: 'ash-discussion-jobs', attributes: { 'aria-live': 'polite' } });
		this.error = h(document, 'div', { attributes: { role: 'alert' } });
		this.syncError = h(document, 'div', { attributes: { role: 'status' } });
		const message = this._register(new InputBox(body, {
			flexibleHeight: true, presentation: 'form', multiline: { sizing: 'auto' },
		}));
		this.input = message.inputElement;
		this.input.value = discussions.draft(id);
		this.composer = message.element;
		this.composer.classList.add('ash-discussion-composer');
		const actions = h(document, 'div', { className: 'ash-discussion-actions' });
		this.composer.append(actions);
		this.mention = this.button(actions, localize('sessions.discussions.mention', 'Mention a Bot'), () => this.chooseBot(false), Lxicon.bot);
		this.task = this.button(actions, localize('sessions.discussions.task', 'Start Task'), () => this.chooseBot(true));
		this.send = this.button(actions, localize('sessions.discussions.send', 'Send'), () => this.submit(), Lxicon.arrowUp);
		this.send.presentation = 'primary';
		body.append(this.header, this.log, this.jobs, this.syncError, this.error, this.composer);
		root.append(body);
		this._register(addDisposableListener(this.input, 'input', () => {
			this.discussions.setDraft(id, this.input.value);
			this.updateControls();
		}));
		this._register(addDisposableListener(this.input, 'keydown', event => {
			if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
				event.preventDefault();
				event.stopPropagation();
				void this.run(() => this.submit());
			}
		}));
		this._register(discussions.onDidChange(() => this.render()));
		this.renderJobs();
		this._register(turns.onDidChange(() => {
			this.renderJobs();
			if (this.visible.get() && this.room?.channel) this.poll.schedule(0);
		}));
		this._register(configuration.onDidChangeConfiguration(() => this.updateControls()));
		this._register(autorun(reader => { discussions.roles.entries.read(reader); this.render(); }));
		this._register(autorunWithStore((reader, store) => {
			if (!visible.read(reader)) { this.poll.cancel(); return; }
			const read = () => {
				const latest = this.messages.at(-1);
				if (latest && !document.hidden) this.discussions.record(this.id, latest, true);
			};
			read();
			store.add(addDisposableListener(document, 'visibilitychange', read));
			if (this.room?.channel && discussions.channels) store.add(discussions.channels.watch());
			void this.sync();
		}));
	}

	private get room(): Discussion | undefined { return this.discussions.find(this.id); }

	private button(parent: HTMLElement, label: string, run: () => void | Promise<void>, icon?: Icon, store = this._store): Button {
		return store.add(new Button(parent, { ...defaultButtonStyles, presentation: 'quiet', label, title: label, icon, iconOnly: !!icon, onClick: () => void this.run(run) }));
	}

	private async run(action: () => void | Promise<void>): Promise<void> {
		this.error.textContent = '';
		try { await action(); }
		catch (error) { if (!this.isDisposed && !isCancellationError(error)) this.error.textContent = toErrorMessage(error); }
	}

	private render(): void {
		const room = this.room;
		if (!room) {
			this.poll.cancel();
			this.messages = [];
			this.ready = false;
			this.log.replaceChildren(this.earlier.element);
			this.earlier.element.hidden = true;
			this.jobs.replaceChildren();
			this.header.replaceChildren();
			this.headerKey = undefined;
			this.composer.hidden = true;
			this.syncError.textContent = localize('sessions.discussions.unavailable', 'This discussion is no longer available.');
			return;
		}
		const space = this.discussions.channels?.space;
		const people = room.memberIds ? space?.members.filter(m => room.memberIds!.includes(m.id)).map(m => m.name) ?? []
			: room.channel ? [localize('sessions.discussions.everyone', 'Everyone in {0}', space?.name)] : [localize('sessions.discussions.local', 'Local discussion')];
		const labels = room.direct
			? isArchivedDirect(room) ? localize('sessions.discussions.formerMember', 'This member has left the space.') : localize('sessions.discussions.private', 'Private chat')
			: [...people, ...room.bots.map(name => '@' + name)].join(' · ');
		const pinned = this.discussions.isPinned(room.id);
		const proactive = this.discussions.proactive(room.id);
		const key = JSON.stringify([room.name, labels, pinned, proactive, room.readOnly]);
		if (key !== this.headerKey) {
			this.headerKey = key;
			this.root.setAttribute('aria-label', room.name);
			this.headerControls.clear();
			const document = this.root.ownerDocument;
			this.header.replaceChildren(h(document, 'div', { className: 'ash-discussion-title' },
				h(document, 'strong', {}, room.name), h(document, 'span', { properties: { title: labels } }, labels)));
			const action = (label: string, icon: Icon, run: () => void | Promise<void>) => this.button(this.header, label, run, icon, this.headerControls);
			action(pinned ? localize('sessions.discussions.unpin', 'Unpin') : localize('sessions.discussions.pin', 'Pin'), pinned ? Lxicon.pinFilled : Lxicon.pin,
				() => this.discussions.update(this.id, { pinned: !pinned }));
			if (!room.readOnly) {
				action(room.direct ? localize('sessions.discussions.newGroup', 'Start a Group Discussion') : localize('sessions.discussions.members', 'Participants'), Lxicon.collab, () => this.discussions.chooseParticipants(this.room));
				if (room.bots.length) action(proactive ? localize('sessions.discussions.manual', 'Reply only when mentioned') : localize('sessions.discussions.auto', 'Let Bots reply to every message sent from here'),
					proactive ? Lxicon.commentDiscussion : Lxicon.bot, () => this.discussions.update(room.id, { proactive: !proactive }));
			}
			if (room.channel) {
				action(localize('sessions.discussions.notes', 'Shared Notes'), Lxicon.fileText, () => this.openResource('notes'));
				action(localize('sessions.discussions.meetings', 'Meeting History'), Lxicon.clockface, () => this.openResource('history'));
				const call = action(localize('sessions.discussions.call', 'Call'), Lxicon.voiceMode, () => this.openResource('call'));
				call.enabled = !isArchivedDirect(room) && this.discussions.canCall;
				if (!this.discussions.canCall) call.element.title = localize('sessions.discussions.desktopCalls', 'Channel calls are available in the desktop app.');
			} else {
				action(localize('sessions.discussions.delete', 'Delete Local Discussion'), Lxicon.trash, () => this.discussions.deleteLocal(this.id));
			}
		}
		this.composer.hidden = !!room.readOnly;
		if (!room.channel) {
			this.ready = true;
			this.setMessages(this.discussions.history(this.id));
		} else if (!this.ready && this.visible.get() && !this.reading) this.poll.schedule(0);
		this.updateControls();
	}

	private async openResource(kind: 'notes' | 'call' | 'history'): Promise<void> {
		await this.commands.executeCommand('sessions.discussions.showSpace');
		const channel = this.room?.channel;
		const pane = this.views.getActiveViewWithId<CollabViewPane>(CHANNELS_VIEW_ID);
		if (!this.isDisposed && channel && pane) await pane.openResource(channel.channelId, kind);
	}

	private updateControls(): void {
		const room = this.room;
		const ai = !!room?.bots.length && !this.configuration.getValue<boolean>(ChatAIDisabledSettingId);
		const label = ai ? localize('sessions.discussions.inputBot', 'Write a message or @mention a Bot') : localize('sessions.discussions.input', 'Write a message');
		this.input.placeholder = label;
		this.input.setAttribute('aria-label', label);
		this.send.enabled = !!this.input.value.trim() && this.ready && !this.sending && !room?.readOnly;
		this.task.element.hidden = this.mention.element.hidden = !ai;
		this.task.enabled = this.send.enabled;
	}

	private async sync(older = false): Promise<void> {
		const channel = this.room?.channel;
		if (!channel || this.reading || !this.visible.get()) return;
		this.reading = true;
		this.earlier.enabled = false;
		try {
			const page = await this.discussions.channels!.messages(channel, older ? { type: 'before', sequence: this.messages[0].sequence }
				: this.ready ? { type: 'after', sequence: this.messages.at(-1)?.sequence ?? 0 } : { type: 'latest' });
			if (this.isDisposed || !this.room) return;
			if (older || !this.ready) this.earlier.element.hidden = !page.hasMore;
			this.ready = true;
			this.syncError.textContent = this.room.readOnly ? localize('sessions.discussions.viewer', 'Read-only discussion') : '';
			if (page.messages.length) this.setMessages(older ? [...page.messages, ...this.messages] : [...this.messages, ...page.messages], older);
			this.updateControls();
		} catch (error) {
			if (!this.isDisposed && !isCancellationError(error)) this.syncError.textContent = toErrorMessage(error);
		} finally {
			this.reading = false;
			this.earlier.enabled = true;
			if (!this.isDisposed && this.visible.get() && this.room) this.poll.schedule();
		}
	}

	private setMessages(messages: readonly ChannelMessage[], older = false): void {
		const previous = this.messages;
		this.messages = messages;
		const latest = messages.at(-1);
		if (latest && this.visible.get() && !this.root.ownerDocument.hidden) this.discussions.record(this.id, latest, true);
		const document = this.root.ownerDocument;
		const atEnd = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 48;
		const height = this.log.scrollHeight;
		const fragment = document.createDocumentFragment();
		const room = this.room!;
		for (const m of older ? messages.slice(0, messages.length - previous.length) : messages.slice(previous.length)) {
			const self = !m.bot && m.memberId === (room.channel?.memberId ?? 'local');
			const avatar = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
			const role = m.bot && this.discussions.role(m.bot);
			renderBotAvatar(avatar, role ? this.discussions.roles.readAvatar(role.id) ?? role.avatar : undefined, m.bot ? Lxicon.bot : Lxicon.account);
			const name = m.bot ? (room.channel ? localize('sessions.discussions.via', '{0} · shared by {1}', this.discussions.title(m.bot), m.author) : this.discussions.title(m.bot)) : m.author;
			const time = new Date(m.timestamp);
			const meta = h(document, 'div', { className: 'ash-discussion-meta' }, name,
				h(document, 'time', { properties: { title: time.toLocaleString() } }, time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })));
			fragment.append(h(document, 'article', { className: self ? 'own' : '' }, avatar, h(document, 'div', {}, meta, h(document, 'p', {}, m.text))));
		}
		if (older) {
			this.earlier.element.after(fragment);
			this.log.scrollTop += this.log.scrollHeight - height;
		} else {
			this.log.append(fragment);
			if (atEnd || !previous.length) this.log.scrollTop = this.log.scrollHeight;
		}
	}

	private async chooseBot(task: boolean): Promise<void> {
		const room = this.room;
		if (!room || room.readOnly) return;
		const items = room.bots.map(name => ({ label: this.discussions.title(name), description: '@' + name, name }));
		const picked = (await this.discussions.pick(task ? localize('sessions.discussions.task', 'Start Task') : localize('sessions.discussions.mention', 'Mention a Bot'), items))?.[0];
		if (!picked || this.isDisposed) return;
		if (!task) {
			this.input.setRangeText('@' + picked.name + ' ', this.input.selectionStart, this.input.selectionEnd, 'end');
			this.discussions.setDraft(this.id, this.input.value);
			this.updateControls();
			this.input.focus();
			return;
		}
		const text = this.input.value.trim();
		if (!text || !(await this.dialogs.confirm({
			message: localize('sessions.discussions.confirmTask', 'Start a task with {0} in the current workspace?', picked.label),
			detail: localize('sessions.discussions.taskDetail', 'The Bot can use tools under the current approval settings. Only this request is sent. Results can be reviewed before sharing.\n\n{0}', text),
			primaryButton: localize('sessions.discussions.task', 'Start Task'),
		})).confirmed || this.isDisposed || text !== this.input.value.trim() || !this.room?.bots.includes(picked.name)) return;
		await this.submit(picked.name);
	}

	private async submit(task?: string): Promise<void> {
		const room = this.room;
		const text = this.input.value.trim();
		if (this.sending || !text || !this.ready || !room || room.readOnly) return;
		const mentioned = mentionedBots(text, room.bots);
		const recipients = task ? [task] : mentioned.length || !this.discussions.proactive(this.id) ? mentioned : room.bots;
		const context = this.messages.slice(-12).map(m => JSON.stringify({ author: m.bot ?? m.author, text: m.text })).join('\n').slice(-12000);
		this.sending = true;
		this.updateControls();
		try {
			if (this.retry?.text !== text) this.retry = { text, requestId: generateUuid() };
			await this.discussions.send(this.id, text, null, this.retry.requestId);
			this.retry = undefined;
			if (this.input.value.trim() === text) {
				this.input.value = '';
				this.discussions.setDraft(this.id, '');
			}
			for (const name of recipients) void this.turns.start(this.id, name, text, !!task, context);
			if (this.isDisposed) return;
			if (room.channel) await this.sync();
			this.log.scrollTop = this.log.scrollHeight;
			this.input.focus();
		} finally { this.sending = false; this.updateControls(); }
	}

	private renderJobs(): void {
		this.jobControls.clear();
		this.jobs.replaceChildren();
		for (const job of this.turns.forRoom(this.id)) {
			const document = this.root.ownerDocument;
			const row = h(document, 'div', { className: 'ash-discussion-job' });
			const status = job.error ?? (job.result ? localize('sessions.discussions.review', 'Preview · only visible here')
				: job.waiting ? localize('sessions.discussions.wait', 'Waiting for input') : localize('sessions.discussions.working', 'Working…'));
			row.append(h(document, 'span', {}, this.discussions.title(job.name) + ' · ' + status));
			if (job.target) this.button(row, localize('sessions.discussions.open', 'Open Session'), async () => {
				await this.commands.executeCommand('sessions.open.code');
				await this.sessions.openThread(job.target!.sessionId, job.target!.threadId);
			}, undefined, this.jobControls);
			if (job.result) this.button(row, localize('sessions.discussions.publish', 'Share Reply'), () => this.turns.publish(job), undefined, this.jobControls).enabled = !job.publishing;
			if (job.result || job.error) this.button(row, localize('sessions.discussions.dismiss', 'Dismiss'), () => this.turns.dismiss(job), Lxicon.closeLarge, this.jobControls);
			if (job.result) row.append(h(document, 'p', {}, job.result));
			this.jobs.append(row);
		}
	}

	focus(): void { (this.composer.hidden ? this.log : this.input).focus(); }
}
