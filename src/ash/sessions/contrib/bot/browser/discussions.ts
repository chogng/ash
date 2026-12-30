import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { derived, observableFromEvent } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ICallService } from '../../../../platform/call/common/callService.js';
import { IChannelService, isArchivedDirect, type ChannelMessage, type ChannelSpace, type DiscussionReference } from '../../../../platform/collab/common/channelService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { DiscussionsPageContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import type { IBotEntry } from './bot.js';
import { IBotsViewState, type BotsViewState } from './botsViewState.js';

export const IDiscussions = createServiceIdentifier<Discussions>('discussions');
export const discussionPrefix = 'discussion:';
const localPrefix = discussionPrefix + 'local:';
const preferencesKey = 'sessions.discussions.preferences';
export const discussionDraftPrefix = 'sessions.discussions.draft.';

interface DiscussionPreferences {
	pinned?: boolean;
	read?: number;
	proactive?: boolean;
	openedAt?: number;
}

export interface Discussion {
	readonly id: string;
	readonly name: string;
	readonly bots: readonly string[];
	readonly channel?: DiscussionReference;
	readonly memberIds?: readonly string[];
	readonly readOnly?: boolean;
	readonly direct?: boolean;
	readonly latest?: ChannelMessage;
	readonly createdAt?: number;
}

interface LocalDiscussion extends Discussion {
	readonly messages: readonly ChannelMessage[];
}

interface Participant extends IQuickPickItem {
	readonly kind: 'member' | 'bot';
	readonly id: string;
}

function load<T>(storage: IStorageService, key: string, fallback: T): T {
	try { return JSON.parse(storage.get(key, StorageScope.WORKSPACE) ?? '') ?? fallback; }
	catch { return fallback; }
}

export function discussionId(space: ChannelSpace, channelId: string): string {
	return discussionPrefix + JSON.stringify([space.serverUrl, space.id, space.memberId, channelId]);
}

export function mentionedBots(text: string, names: readonly string[]): string[] {
	const ordered = [...names].sort((a, b) => b.length - a.length);
	const result = new Set<string>();
	for (const match of text.matchAll(/(?:^|[\s,.:!?，。：！？、])@/gu)) {
		const tail = text.slice(match.index + match[0].length);
		const name = ordered.find(candidate => tail.startsWith(candidate) && /^(?:$|[\s,.:!?，。：！？、])/u.test(tail.slice(candidate.length)));
		if (name) result.add(name);
	}
	return [...result];
}

/** Only this window's user can request a local role. Shared names never resolve to instructions or credentials. */
export class Discussions extends Disposable {
	declare readonly _serviceBrand: undefined;
	readonly channels: IChannelService | undefined;
	readonly canCall: boolean;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly recentMessages = new Map<string, ChannelMessage>();
	private openingDirect = false;
	readonly active;
	private readonly local = new Map<string, LocalDiscussion>();
	private readonly preferences: Record<string, DiscussionPreferences>;
	constructor(
		@IInstantiationService instantiation: IInstantiationService,
		@IContextKeyService contexts: IContextKeyService,
		@IBotsViewState readonly roles: BotsViewState,
		@IStorageService private readonly storage: IStorageService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IDialogService private readonly dialogs: IDialogService,
		@ICommandService private readonly commands: ICommandService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		const selected = observableFromEvent(this, contexts.onDidChangeContext, () => contexts.getValue(DiscussionsPageContext.key));
		this.active = derived(reader => selected.read(reader) ? roles.activeBot.read(reader) : undefined);
		this.channels = instantiation.invokeFunction(accessor => accessor.getOptional(IChannelService));
		const calls = instantiation.invokeFunction(accessor => accessor.getOptional(ICallService));
		this.canCall = !!calls && calls.canStart !== false;
		this.preferences = load(storage, preferencesKey, {});
		const refresh = (key: string) => {
			const room = load<LocalDiscussion | undefined>(storage, key, undefined);
			if (room?.id === key && !room.channel && Array.isArray(room.messages) && Array.isArray(room.bots)) this.local.set(key, room);
			else this.local.delete(key);
		};
		for (const key of storage.keys(StorageScope.WORKSPACE, StorageTarget.MACHINE)) if (key.startsWith(localPrefix)) refresh(key);
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.WORKSPACE && event.key.startsWith(localPrefix)) { refresh(event.key); this.changed.fire(); }
		}));
		if (this.channels) this._register(this.channels.onDidChange(() => {
			const space = this.channels?.space;
			const visible = new Set(space?.channels.map(channel => discussionId(space, channel.id)));
			for (const id of this.recentMessages.keys()) if (!visible.has(id)) this.recentMessages.delete(id);
			const active = this.roles.activeBot.get();
			if (active.startsWith(discussionPrefix) && !active.startsWith(localPrefix) && !visible.has(active)) {
				void this.closeActive();
			}
			this.changed.fire();
		}));
	}

	get entries(): Discussion[] {
		const space = this.channels?.space;
		const entries: Discussion[] = [...this.local.values()].map(room => ({ ...room, latest: room.messages.at(-1) }));
		if (space) {
			const readOnly = space.members.find(m => m.id === space.memberId)?.role === 'viewer';
			for (const channel of space.channels) {
				const id = discussionId(space, channel.id);
				const cached = this.recentMessages.get(id);
				const latest = cached && cached.sequence > (channel.latest?.sequence ?? 0) ? cached : channel.latest;
				entries.push({
					id, latest, direct: channel.direct, name: channel.name, memberIds: channel.memberIds, readOnly: readOnly || isArchivedDirect(channel),
					channel: { serverUrl: space.serverUrl, spaceId: space.id, memberId: space.memberId, channelId: channel.id },
					bots: channel.bots ?? [],
				});
			}
		}
		return entries;
	}

	find(id: string): Discussion | undefined { return this.entries.find(entry => entry.id === id); }
	history(id: string): readonly ChannelMessage[] { return this.local.get(id)?.messages ?? []; }

	openedAt(id: string): number | undefined { return this.preferences[id]?.openedAt; }
	isPinned(id: string): boolean { return !!this.preferences[id]?.pinned; }
	proactive(id: string): boolean { return !!this.preferences[id]?.proactive; }
	update(id: string, values: DiscussionPreferences): void {
		this.preferences[id] = { ...this.preferences[id], ...values };
		this.storage.store(preferencesKey, JSON.stringify(this.preferences), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.changed.fire();
	}

	async forgetBot(id: string): Promise<void> {
		if (this.active.get() === id) await this.closeActive();
		if (this.preferences[id]) {
			delete this.preferences[id];
			this.storage.store(preferencesKey, JSON.stringify(this.preferences), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	open(id: string): void {
		void this.commands.executeCommand('sessions.discussions.openBot', id).catch(error => this.notifications.error(error));
	}

	private async closeActive(): Promise<void> {
		if (this.active.get()) await this.commands.executeCommand('sessions.open.code', 'conversation').catch(error => this.notifications.error(error));
	}

	draft(id: string): string {
		return this.storage.get(discussionDraftPrefix + id, StorageScope.WORKSPACE) ?? '';
	}

	setDraft(id: string, value: string): void {
		const key = discussionDraftPrefix + id;
		if (value) this.storage.store(key, value, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		else this.storage.remove(key, StorageScope.WORKSPACE);
	}

	record(id: string, latest: ChannelMessage, viewed: boolean): void {
		const current = this.recentMessages.get(id)?.sequence ?? 0;
		if (id.startsWith(discussionPrefix) && !id.startsWith(localPrefix) && latest.sequence > current) this.recentMessages.set(id, latest);
		if (viewed && (this.preferences[id]?.read ?? 0) < latest.sequence) this.update(id, { read: latest.sequence });
		else if (latest.sequence > current && !id.startsWith(localPrefix)) this.changed.fire();
	}

	isUnread(room: Discussion): boolean {
		const message = room.latest;
		return !!message && (this.preferences[room.id]?.read ?? 0) < message.sequence
			&& (!!message.bot || message.memberId !== (room.channel?.memberId ?? 'local'));
	}

	private sameSpace(space: ChannelSpace | undefined): boolean {
		const current = this.channels?.space;
		return current === space || !!space && current?.serverUrl === space.serverUrl && current.id === space.id
			&& current.memberId === space.memberId && current.revision === space.revision;
	}

	async openDirect(memberId: string): Promise<void> {
		const space = this.channels?.space;
		if (!space || !this.channels || this.openingDirect) return;
		const find = (snapshot: ChannelSpace) => snapshot.channels.find(c => c.direct && c.memberIds?.includes(memberId));
		let direct = find(space);
		if (!direct) {
			this.openingDirect = true;
			try {
				await this.channels.edit({ type: 'startDirect', memberId });
				if (this.channels.error === 'conflict') await this.channels.refresh();
				const current = this.channels.space;
				if (!current || current.id !== space.id || current.serverUrl !== space.serverUrl || current.memberId !== space.memberId || this.isDisposed) return;
				direct = find(current);
			} finally { this.openingDirect = false; }
		}
		if (!direct) throw new Error(localize('sessions.discussions.directFailed', 'Unable to open the private chat. Check space permissions.'));
		this.open(discussionId(space, direct.id));
	}

	async deleteLocal(id: string): Promise<void> {
		const room = this.local.get(id);
		if (!room || !(await this.dialogs.confirm({
			message: localize('sessions.discussions.confirmDelete', 'Delete “{0}” and its local discussion history?', room.name),
			primaryButton: localize('sessions.discussions.delete', 'Delete Local Discussion'),
		})).confirmed || this.isDisposed) return;
		if (this.active.get() === id) await this.closeActive();
		this.setDraft(id, '');
		delete this.preferences[id];
		this.storage.store(preferencesKey, JSON.stringify(this.preferences), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.local.delete(id);
		this.storage.remove(id, StorageScope.WORKSPACE);
	}

	private save(room: LocalDiscussion): void {
		this.local.set(room.id, room);
		this.storage.store(room.id, JSON.stringify(room), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	async send(id: string, text: string, bot: string | null, requestId: string): Promise<ChannelMessage> {
		const room = this.find(id);
		if (!room || room.readOnly || (bot && !room.bots.includes(bot))) throw new Error(localize('sessions.discussions.unavailable', 'This discussion is no longer available.'));
		if (!text.trim() || new TextEncoder().encode(text).length > 16384) throw new Error(localize('sessions.discussions.size', 'Enter a message of up to 16 KB.'));
		let message: ChannelMessage;
		if (room.channel) {
			const receipt = await this.channels!.messages(room.channel, { type: 'send', requestId, text, bot });
			message = receipt.messages[0];
			if (!message) throw new Error(localize('sessions.discussions.noReceipt', 'The server did not confirm delivery.'));
		} else {
			const messages = this.history(id);
			message = { author: localize('sessions.bots.you', 'You'), memberId: 'local', sequence: messages.length + 1, bot, text, timestamp: Date.now() };
			this.save({ ...room, messages: [...messages, message] });
		}
		this.record(id, message, !bot);
		return message;
	}

	/** A name shared by several installed roles is ambiguous. Require a unique match before execution. */
	role(name: string): IBotEntry | undefined {
		const matches = this.roles.entries.get().filter(entry => entry.agent.name === name);
		return matches.length === 1 ? matches[0] : undefined;
	}

	title(name: string): string { return this.role(name)?.title ?? name; }

	async pick<T extends IQuickPickItem>(title: string, items: readonly T[], multiple = false, description?: string): Promise<readonly T[] | undefined> {
		using resources = new DisposableStore();
		const picker = resources.add(this.quickInput.createQuickPick<T>());
		picker.ariaLabel = picker.placeholder = title;
		picker.description = description;
		picker.canSelectMany = multiple;
		picker.items = items;
		if (multiple) {
			picker.selectedItems = items.filter(item => item.picked);
			if (!this.channels?.space) {
				picker.buttons = [{ label: localize('sessions.discussions.space', 'Discussion Space') }];
				resources.add(picker.onDidTriggerButton(() => {
					picker.hide();
					void this.commands.executeCommand('sessions.discussions.showSpace');
				}));
			}
		}
		return await new Promise(resolve => {
			resources.add(picker.onDidHide(() => resolve(undefined)));
			resources.add(picker.onDidAccept(() => {
				if (!multiple && !picker.selectedItems.length) return;
				resolve([...picker.selectedItems]);
				picker.hide();
			}));
			picker.show();
		});
	}

	async chooseParticipants(current?: Discussion, initial?: IBotEntry): Promise<void> {
		const direct = current?.direct ? current : undefined;
		if (direct) current = undefined;
		const space = this.channels?.space;
		const publicChannel = !!current?.channel && !current.memberIds;
		const people = !publicChannel && space && space.members.some(m => m.id === space.memberId && m.role !== 'viewer')
			? space.members.filter(m => m.id !== space.memberId) : [];
		const existing = current?.bots ?? (initial?.agent ? [initial.agent.name] : []);
		const names = new Set([...existing, ...this.roles.entries.get().map(entry => entry.agent.name)]);
		const items: Participant[] = [
			...people.map(m => ({ kind: 'member' as const, label: m.name, id: m.id, picked: (current ?? direct)?.memberIds?.includes(m.id), description: space?.name })),
			...[...names].map(name => ({ kind: 'bot' as const, label: this.title(name), id: name, picked: existing.includes(name), description: '@' + name })),
		];
		const selected = await this.pick(current ? localize('sessions.discussions.members', 'Participants') : localize('sessions.discussions.new', 'New Discussion'), items, true,
			current?.channel ? localize('sessions.discussions.visibility', 'New members can read the full discussion history and notes.')
				: !space ? localize('sessions.discussions.connect', 'Choose local Bots. Connect a discussion space to invite people.')
					: localize('sessions.discussions.fresh', 'Choose one contact to chat privately or several to start a group without previous messages.'));
		if (!selected || this.isDisposed || !this.sameSpace(space)) return;
		const bots = selected.filter(item => item.kind === 'bot').map(item => item.id);
		const peopleIds = selected.filter(item => item.kind === 'member').map(item => item.id);
		if (bots.length > 16 || (!current && !selected.length)) throw new Error(localize('sessions.discussions.count', 'Choose at least one participant and up to 16 Bots.'));
		if (!current && selected.length === 1) {
			if (peopleIds.length) return this.openDirect(peopleIds[0]);
			const bot = this.role(bots[0]);
			if (!bot) throw new Error(localize('sessions.discussions.missingBot', 'No unique local Bot matches @{0}.', bots[0]));
			this.open(bot.id);
			return;
		}
		if (current?.channel) {
			const added = people.filter(p => peopleIds.includes(p.id) && !current.memberIds?.includes(p.id));
			if (added.length && !(await this.dialogs.confirm({
				message: localize('sessions.discussions.share', 'Share the full discussion history and notes with {0}?', added.map(m => m.name).join(', ')),
				primaryButton: localize('sessions.discussions.invite', 'Invite'),
			})).confirmed) return;
			if (!this.sameSpace(space)) return;
			await this.channels!.edit({ type: 'setParticipants', channelId: current.channel.channelId, memberIds: publicChannel ? null : [space!.memberId, ...peopleIds], bots });
		} else if (current && !peopleIds.length) {
			this.save({ ...current, bots, messages: this.history(current.id) });
			return;
		} else {
			const name = await this.quickInput.input({
				title: localize('sessions.discussions.topic', 'Discussion topic'),
				value: current?.name ?? selected.map(item => item.label).join(', ').slice(0, 80),
				validateInput: async value => !value.trim() || value.trim().length > 80 || /[\/\r\n]/u.test(value)
					? localize('sessions.discussions.name', 'Enter a name of 1–80 characters without slashes.') : undefined,
			});
			if (!name?.trim() || this.isDisposed) return;
			if (!peopleIds.length) {
				const id = localPrefix + generateUuid();
				this.save({ id, name: name.trim(), bots, messages: [], createdAt: Date.now() });
				this.open(id);
				return;
			}
			if (!space || !this.channels || !this.sameSpace(space)) return;
			await this.channels.edit({ type: 'startDiscussion', name: name.trim(), bots, memberIds: [space.memberId, ...peopleIds] });
			const result = this.channels.space;
			if (!result || result.id !== space.id || result.memberId !== space.memberId || result.serverUrl !== space.serverUrl) return;
			const created = result.channels.find(c => !space.channels.some(old => old.id === c.id));
			if (created && !this.channels.error) this.open(discussionId(space, created.id));
		}
		if (this.channels?.error) throw new Error(localize('sessions.discussions.updateFailed', 'Could not update participants. Refresh the space and try again.'));
	}
}
