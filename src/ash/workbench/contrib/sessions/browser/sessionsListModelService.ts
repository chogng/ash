import type { IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { derived, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { getLxiconDefinition } from '../../../../base/common/lxiconsUtil.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import type { Event } from '../../../../base/common/event.js';
import { toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { readStoredOrder, resolveSectionOrder, storeReorderedIds } from '../../../services/sessions/common/sessionsListStorage.js';
import type { ISession } from '../../../services/sessions/common/session.js';
import type { ISessionStatusIcon } from './sessionStatusIcon.js';

type SessionListIdentity = Pick<ISession, 'sessionId' | 'source'>;

export type SessionSortMode = 'name' | 'created' | 'updated';
export type SessionSortDirection = 'ascending' | 'descending';
const sessionGroupings = ['none', 'projects', 'repository', 'status', 'environment'] as const;
export type SessionGrouping = typeof sessionGroupings[number];
export type AutomationSessionsListMode = 'always' | 'afterReply' | 'never';
const listModes = ['chat', 'code'] as const;
export type SessionsListMode = typeof listModes[number];
export type SessionListTarget = 'previous' | 'next' | 'last' | number;
interface ISessionsListTree {
	read(): readonly ISessionsListTreeNode[];
	navigate(target: SessionListTarget): void;
}

export interface ISessionsListTreeNode {
	readonly id: string;
	readonly label: string;
	readonly kind: 'section' | 'session' | 'chat' | 'draft' | 'project';
	readonly collapsed?: boolean;
	readonly sessionId?: string;
	readonly threadId?: string;
	readonly children?: readonly ISessionsListTreeNode[];
}

export interface ISessionsListNotice {
	readonly mode?: SessionsListMode;
	readonly message: string;
	readonly actions: readonly { readonly label: string; run(): void | Promise<void>; }[];
	dismiss(): void;
}

/** A destination in Recents that owns its navigation and actions independently of a session. */
export interface ISessionsListRecentItem {
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly sidebarIcon: Icon;
	readonly mode?: SessionsListMode;
	/** Reuse the native root row, including its placement and menu, once this conversation is saved. */
	readonly sessionId?: string;
	readonly status?: ISessionStatusIcon;
	readonly pinned?: boolean;
	readonly setPinned?: (pinned: boolean) => void;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly selected: boolean;
	open(): void;
	getActions(): IAction[];
}

type SessionsListRecentSource = IObservable<readonly ISessionsListRecentItem[]>;

export interface ISessionsListModelService {
	readonly recentItems: SessionsListRecentSource;
	registerRecentItems(items: SessionsListRecentSource): IDisposable;
	readonly notices: IObservable<readonly ISessionsListNotice[]>;
	showNotice(notice: ISessionsListNotice): IDisposable;
	readonly onDidChange: Event<void>;
	getSort(mode: SessionsListMode): { readonly field: SessionSortMode; readonly direction: SessionSortDirection; };
	setSortMode(mode: SessionsListMode, field: SessionSortMode): void;
	setSortDirection(mode: SessionsListMode, direction: SessionSortDirection): void;
	getGrouping(mode: SessionsListMode): SessionGrouping;
	setGrouping(mode: SessionsListMode, grouping: SessionGrouping): void;
	resetFilters(mode: SessionsListMode): (() => void) | undefined;
	readonly showAttentionGroup: boolean;
	setShowAttentionGroup(show: boolean): void;
	readonly showComparisonGroups: boolean;
	setShowComparisonGroups(show: boolean): void;
	readonly automationSessionsMode: AutomationSessionsListMode;
	setAutomationSessionsMode(mode: AutomationSessionsListMode): void;
	readonly showAutomationRuns: boolean;
	setShowAutomationRuns(show: boolean): void;
	getAutomationSessionOverride(session: SessionListIdentity): 'show' | 'hide' | undefined;
	setAutomationSessionOverride(session: ISession, override: 'show' | 'hide' | undefined): void;
	recordAutomationSessionReply(session: ISession): void;
	recordDiscussionRun(session: SessionListIdentity): void;
	isSessionListed(session: SessionListIdentity, needsAttention?: boolean): boolean;
	getSessionOrder(mode: SessionsListMode, section: string, visibleIds: readonly string[]): readonly string[];
	moveSession(mode: SessionsListMode, section: string, visibleIds: readonly string[], id: string, targetId: string): void;
	isSessionPinned(session: SessionListIdentity): boolean;
	pinSession(session: SessionListIdentity): void;
	unpinSession(session: SessionListIdentity): void;
	getRowIcon(rowId: string, scope?: 'catalog'): string | undefined;
	setRowIcon(rowId: string, iconId: string | undefined, scope?: 'catalog'): void;
	registerTree(mode: SessionsListMode, tree: ISessionsListTree): IDisposable;
	readTree(mode: SessionsListMode): readonly ISessionsListTreeNode[] | undefined;
	navigateSession(mode: SessionsListMode, target: SessionListTarget): void;
}

export const ISessionsListModelService = createServiceIdentifier<ISessionsListModelService>('sessionsListModelService');

const automationVisibilityKey = 'sessions.list.showAutomationSessions';
const automationFilterKey = 'sessions.list.showAutomationRuns';
const automationOverridePrefix = 'sessions.list.automationOverride.';
const automationReplyPrefix = 'sessions.list.automationReply.';
const sortModeKey = 'sessions.list.sortMode';
const sortDirectionKey = 'sessions.list.sortDirection';
const groupingKey = 'sessions.list.grouping';
const comparisonGroupsKey = 'sessions.list.showComparisonGroups';
const attentionGroupKey = 'sessions.list.showAttentionGroup';
const manualOrderPrefix = 'sessions.list.manualOrder.';
const discussionRunPrefix = 'sessions.list.discussionRun.';
const pinnedSessionPrefix = 'sessions.list.pinned.';
const rowIconPrefix = 'sessions.list.rowIcon.';
// Preserve existing catalog conversation icons in their original profile namespace.
const catalogRowIconPrefix = 'sessions.chat.icon:';

/** Owns profile-local list filters, pins, and manual row order. */
export class SessionsListModelService implements ISessionsListModelService {
	private readonly recentSources = observableValue<readonly SessionsListRecentSource[]>(this, []);
	readonly recentItems = derived(reader => this.recentSources.read(reader).flatMap(items => items.read(reader)));

	registerRecentItems(items: SessionsListRecentSource): IDisposable {
		this.recentSources.set([...this.recentSources.get(), items]);
		return toDisposable(() => this.recentSources.set(this.recentSources.get().filter(source => source !== items)));
	}

	readonly onDidChange: Event<void>;
	private readonly activeNotices = observableValue<readonly ISessionsListNotice[]>(this, []);
	readonly notices = this.activeNotices;

	showNotice(notice: ISessionsListNotice): IDisposable {
		this.activeNotices.set([notice, ...this.activeNotices.get()]);
		return toDisposable(() => {
			this.activeNotices.set(this.activeNotices.get().filter(value => value !== notice));
		});
	}

	private readonly trees = new Map<SessionsListMode, ISessionsListTree>();

	registerTree(mode: SessionsListMode, tree: ISessionsListTree): IDisposable {
		this.trees.set(mode, tree);
		return toDisposable(() => {
			if (this.trees.get(mode) === tree) this.trees.delete(mode);
		});
	}

	readTree(mode: SessionsListMode): readonly ISessionsListTreeNode[] | undefined {
		return this.trees.get(mode)?.read();
	}

	navigateSession(mode: SessionsListMode, target: SessionListTarget): void {
		this.trees.get(mode)?.navigate(target);
	}

	constructor(@IStorageService private readonly storage: IStorageService) {
		this.migrateViewPreferences();
		this.onDidChange = (listener, thisArgs, disposables) => storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && (event.key === automationVisibilityKey || event.key.startsWith(`${sortModeKey}.`)
				|| event.key.startsWith(`${sortDirectionKey}.`) || event.key.startsWith(`${groupingKey}.`) || event.key === comparisonGroupsKey
				|| event.key === attentionGroupKey || event.key === automationFilterKey
				|| event.key.startsWith(discussionRunPrefix) || event.key.startsWith(automationOverridePrefix) || event.key.startsWith(automationReplyPrefix)
				|| event.key.startsWith(pinnedSessionPrefix) || event.key.startsWith(manualOrderPrefix) || event.key.startsWith(rowIconPrefix) || event.key.startsWith(catalogRowIconPrefix))) {
				listener.call(thisArgs);
			}
		}, undefined, disposables);
	}

	getSort(mode: SessionsListMode): { readonly field: SessionSortMode; readonly direction: SessionSortDirection; } {
		const value = this.storage.get(`${sortModeKey}.${mode}`, StorageScope.PROFILE);
		const field = value === 'created' || value === 'name' ? value : 'updated';
		const direction = this.storage.get(`${sortDirectionKey}.${mode}`, StorageScope.PROFILE);
		return {
			field,
			direction: direction === 'ascending' || direction === 'descending' ? direction : field === 'name' ? 'ascending' : 'descending',
		};
	}

	setSortMode(mode: SessionsListMode, field: SessionSortMode): void {
		this.storage.store(`${sortModeKey}.${mode}`, field, StorageScope.PROFILE, StorageTarget.USER);
	}

	setSortDirection(mode: SessionsListMode, direction: SessionSortDirection): void {
		this.storage.store(`${sortDirectionKey}.${mode}`, direction, StorageScope.PROFILE, StorageTarget.USER);
	}

	private migrateViewPreferences(): void {
		const preferences = [
			[sortModeKey, ['name', 'created', 'updated']],
			[sortDirectionKey, ['ascending', 'descending']],
			[groupingKey, sessionGroupings],
		] as const;
		const migrated = new Map<string, string>();
		for (const [key, valid] of preferences) {
			const legacy = this.storage.get(key, StorageScope.PROFILE);
			if (legacy === undefined || !valid.some(value => value === legacy)) continue;
			const targets = listModes.map(mode => {
				const keyForMode = `${key}.${mode}`;
				return { key: keyForMode, value: this.storage.get(keyForMode, StorageScope.PROFILE) };
			});
			if (targets.some(target => target.value !== undefined && target.value !== legacy)) {
				console.warn(`Cannot migrate ${key}: a mode already has a different preference.`);
				continue;
			}
			for (const target of targets) {
				if (target.value === undefined) this.storage.store(target.key, legacy, StorageScope.PROFILE, StorageTarget.USER);
			}
			migrated.set(key, legacy);
		}
		if (!migrated.size) return;
		// Keep the legacy values until both copies have reached durable storage.
		void this.storage.flush().then(() => {
			for (const [key, value] of migrated) {
				if (this.storage.get(key, StorageScope.PROFILE) === value) this.storage.remove(key, StorageScope.PROFILE);
			}
		}).catch(onUnexpectedError);
	}

	getGrouping(mode: SessionsListMode): SessionGrouping {
		const value = this.storage.get(`${groupingKey}.${mode}`, StorageScope.PROFILE);
		return sessionGroupings.find(grouping => grouping === value) ?? 'projects';
	}

	setGrouping(mode: SessionsListMode, grouping: SessionGrouping): void {
		this.storage.store(`${groupingKey}.${mode}`, grouping, StorageScope.PROFILE, StorageTarget.USER);
	}

	resetFilters(mode: SessionsListMode): (() => void) | undefined {
		const keys = [`${groupingKey}.${mode}`, `${sortModeKey}.${mode}`, `${sortDirectionKey}.${mode}`,
			automationVisibilityKey, automationFilterKey, attentionGroupKey];
		if (mode === 'code') keys.push(comparisonGroupsKey);
		const previous = new Map<string, string>();
		for (const key of keys) {
			const value = this.storage.get(key, StorageScope.PROFILE);
			if (value !== undefined) {
				previous.set(key, value);
				this.storage.remove(key, StorageScope.PROFILE);
			}
		}
		if (!previous.size) return undefined;
		return () => {
			for (const [key, value] of previous) {
				// Another view may have changed one preference since this reset.
				if (this.storage.get(key, StorageScope.PROFILE) === undefined) {
					this.storage.store(key, value, StorageScope.PROFILE, StorageTarget.USER);
				}
			}
			previous.clear();
		};
	}

	get showAttentionGroup(): boolean {
		return this.storage.getBoolean(attentionGroupKey, StorageScope.PROFILE, false);
	}

	setShowAttentionGroup(show: boolean): void {
		this.storage.store(attentionGroupKey, show, StorageScope.PROFILE, StorageTarget.USER);
	}

	get showComparisonGroups(): boolean {
		return this.storage.getBoolean(comparisonGroupsKey, StorageScope.PROFILE, true);
	}

	setShowComparisonGroups(show: boolean): void {
		this.storage.store(comparisonGroupsKey, show, StorageScope.PROFILE, StorageTarget.USER);
	}

	get automationSessionsMode(): AutomationSessionsListMode {
		const value = this.storage.get(automationVisibilityKey, StorageScope.PROFILE);
		if (value === 'true' || value === 'always') return 'always';
		return value === 'afterReply' ? 'afterReply' : 'never';
	}

	setAutomationSessionsMode(mode: AutomationSessionsListMode): void {
		this.storage.store(automationVisibilityKey, mode, StorageScope.PROFILE, StorageTarget.USER);
	}

	get showAutomationRuns(): boolean {
		return this.storage.getBoolean(automationFilterKey, StorageScope.PROFILE, false);
	}

	setShowAutomationRuns(show: boolean): void {
		this.storage.store(automationFilterKey, show, StorageScope.PROFILE, StorageTarget.USER);
	}

	getAutomationSessionOverride(session: SessionListIdentity): 'show' | 'hide' | undefined {
		const value = this.storage.get(automationOverridePrefix + session.sessionId, StorageScope.PROFILE);
		return value === 'show' || value === 'hide' ? value : undefined;
	}

	setAutomationSessionOverride(session: ISession, override: 'show' | 'hide' | undefined): void {
		if (session.source !== 'automation') return;
		this.storage.store(automationOverridePrefix + session.sessionId, override, StorageScope.PROFILE, StorageTarget.USER);
	}

	recordAutomationSessionReply(session: ISession): void {
		if (session.source !== 'automation') return;
		this.storage.store(automationReplyPrefix + session.sessionId, true, StorageScope.PROFILE, StorageTarget.USER);
	}

	/** Agent replies share their discussion's row, even after a restart or a change of space. */
	recordDiscussionRun(session: SessionListIdentity): void {
		this.storage.store(discussionRunPrefix + session.sessionId, true, StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	isSessionListed(session: SessionListIdentity, needsAttention = false): boolean {
		if (session.source !== 'automation') {
			return needsAttention || !this.storage.getBoolean(discussionRunPrefix + session.sessionId, StorageScope.PROFILE, false) || this.isSessionPinned(session);
		}
		const override = this.getAutomationSessionOverride(session);
		if (override !== undefined) return override === 'show';
		if (this.showAutomationRuns) return true;
		const mode = this.automationSessionsMode;
		return mode === 'always' || mode === 'afterReply'
			&& this.storage.getBoolean(automationReplyPrefix + session.sessionId, StorageScope.PROFILE, false);
	}

	getSessionOrder(mode: SessionsListMode, section: string, visibleIds: readonly string[]): readonly string[] {
		return resolveSectionOrder(readStoredOrder(this.storage, this.manualOrderKey(mode, section)), visibleIds);
	}

	moveSession(mode: SessionsListMode, section: string, visibleIds: readonly string[], id: string, targetId: string): void {
		storeReorderedIds(this.storage, this.manualOrderKey(mode, section), visibleIds, id, targetId);
	}

	private manualOrderKey(mode: SessionsListMode, section: string): string {
		// Existing orders were saved while using the catalog's updated-time order.
		const { field, direction } = this.getSort(mode);
		const scope = `${mode}:${section}`;
		if (field === 'updated' && direction === 'descending') {
			return manualOrderPrefix + scope;
		}
		if (field === 'created' && direction === 'descending') {
			return manualOrderPrefix + `created:${scope}`;
		}
		return manualOrderPrefix + `${field}:${direction}:${scope}`;
	}

	isSessionPinned(session: SessionListIdentity): boolean {
		return this.storage.getBoolean(pinnedSessionPrefix + session.sessionId, StorageScope.PROFILE, false);
	}

	pinSession(session: SessionListIdentity): void {
		this.storage.store(pinnedSessionPrefix + session.sessionId, true, StorageScope.PROFILE, StorageTarget.USER);
	}

	getRowIcon(rowId: string, scope?: 'catalog'): string | undefined {
		return this.storage.get((scope === 'catalog' ? catalogRowIconPrefix : rowIconPrefix) + rowId, StorageScope.PROFILE);
	}

	setRowIcon(rowId: string, iconId: string | undefined, scope?: 'catalog'): void {
		if (iconId !== undefined && !getLxiconDefinition(iconId)) { return; }
		this.storage.store((scope === 'catalog' ? catalogRowIconPrefix : rowIconPrefix) + rowId, iconId, StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	unpinSession(session: SessionListIdentity): void {
		this.storage.store(pinnedSessionPrefix + session.sessionId, false, StorageScope.PROFILE, StorageTarget.USER);
	}
}
