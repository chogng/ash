import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { getSessionById, ISessionsManagementService } from '../common/sessionsManagement.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { isRecord } from '../../../../base/common/types.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

const groupSectionPrefix = 'group:';

export function getSessionGroupSectionId(groupId: string): string {
	return groupSectionPrefix + groupId;
}

export function getSessionGroupIdOfSection(sectionId: string): string | undefined {
	return sectionId.startsWith(groupSectionPrefix) ? sectionId.slice(groupSectionPrefix.length) : undefined;
}

export interface ISessionGroupAppearance {
	readonly icon?: string;
	readonly color?: string;
}

export interface ISessionGroup extends ISessionGroupAppearance {
	readonly sectionId: string;
	readonly name: string;
	readonly kind?: 'comparison';
	readonly sessionIds: readonly string[];
}

export type SessionGroupDestination = string | null | { readonly newGroup: string; };

export function getSessionGroupDestinations(groups: ISessionGroupsService, sessionId?: string) {
	const available = groups.getGroups().filter(group => !group.kind);
	const current = sessionId ? available.find(group => group.sessionIds.includes(sessionId))?.sectionId ?? null : null;
	return { available, current };
}

/** Profile presentation state; session lifecycle and history remain in the product backend. */
export interface ISessionGroupsService {
	getGroups(): readonly ISessionGroup[];
	readonly onDidChange: import('../../../../base/common/event.js').Event<void>;
	createGroup(name: string, signal?: AbortSignal, kind?: ISessionGroup['kind']): Promise<ISessionGroup>;
	renameGroup(sectionId: string, name: string, signal?: AbortSignal): Promise<void>;
	/** Omitted fields retain their values. An explicit undefined clears a field. */
	setGroupAppearance(sectionId: string, patch: ISessionGroupAppearance): Promise<void>;
	deleteGroup(sectionId: string, signal?: AbortSignal): Promise<void | (() => Promise<void>)>;
	move(sessionId: string, destination: SessionGroupDestination, signal?: AbortSignal): Promise<void>;
	reorder(sectionId: string, sessionIds: readonly string[], signal?: AbortSignal): Promise<void>;
}
export const ISessionGroupsService = createServiceIdentifier<ISessionGroupsService>('sessionGroupsService');
const STORAGE_KEY = 'sessions.groups';

export class SessionGroupsService extends Disposable implements ISessionGroupsService {
	private readonly state = observableValue<readonly ISessionGroup[]>(this, []);
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private stored: string | undefined;
	private pending: Promise<void> = Promise.resolve();

	constructor(@IStorageService private readonly storage: IStorageService, @ISessionsManagementService private readonly sessions: ISessionsManagementService) {
		super();
		this.reload();
		this.removeArchivedMembership();
		this._register(sessions.onDidChange(() => this.removeArchivedMembership()));
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key === STORAGE_KEY) this.reload();
		}));
	}
	private removeArchivedMembership(): void {
		const archived = new Set<string>();
		for (const group of this.getGroups()) {
			for (const id of group.sessionIds) {
				if (getSessionById(this.sessions, id)?.isArchived.get() === true) { archived.add(id); }
			}
		}
		if (archived.size) {
			void this.change(groups => groups.map(group => ({ ...group, sessionIds: group.sessionIds.filter(id => !archived.has(id)) }))).catch(onUnexpectedError);
		}
	}
	getGroups(): readonly ISessionGroup[] { return this.state.get(); }
	private reload(): void {
		const raw = this.storage.get(STORAGE_KEY, StorageScope.PROFILE);
		if (raw === this.stored) return;
		const groups: unknown = raw === undefined ? [] : JSON.parse(raw);
		if (!Array.isArray(groups) || groups.length > 100) throw new Error('Invalid saved session groups');
		const sections = new Set<string>();
		const sessions = new Set<string>();
		for (const group of groups) {
			if (!isRecord(group) || typeof group.sectionId !== 'string' || !group.sectionId || sections.has(group.sectionId) || (group.kind !== undefined && group.kind !== 'comparison') || typeof group.name !== 'string' || !group.name.trim() || group.name.length > 128 || !Array.isArray(group.sessionIds) || group.sessionIds.length > 1000) throw new Error('Invalid saved session group');
			sections.add(group.sectionId);
			if (!isAppearanceId(group.icon) || !isAppearanceId(group.color)) throw new Error('Invalid saved session group appearance');
			for (const id of group.sessionIds) {
				if (typeof id !== 'string' || !id || sessions.has(id)) throw new Error('Invalid saved session group membership');
				sessions.add(id);
			}
		}
		this.stored = raw;
		this.state.set(groups as ISessionGroup[]);
		this.changed.fire();
	}
	private async change(update: (groups: readonly ISessionGroup[]) => readonly ISessionGroup[], signal?: AbortSignal): Promise<void> {
		// Serialize writes within the window and read storage anew to incorporate other windows.
		const next = this.pending.then(async () => {
			this.assertNotDisposed();
			if (signal) throwIfCancelled(signal);
			this.reload();
			const current = this.getGroups();
			const groups = update(current);
			if (groups === current) return;
			this.storage.store(STORAGE_KEY, JSON.stringify(groups), StorageScope.PROFILE, StorageTarget.USER);
			this.reload();
			await this.storage.flush();
		});
		this.pending = next.catch(() => { });
		await next;
	}
	async createGroup(name: string, signal?: AbortSignal, kind?: ISessionGroup['kind']): Promise<ISessionGroup> {
		const group: ISessionGroup = { sectionId: generateUuid(), name: validName(name), ...(kind ? { kind } : {}), sessionIds: [] };
		await this.change(groups => {
			if (groups.length >= 100) throw new Error('Maximum session groups reached');
			return [...groups, group];
		}, signal);
		return group;
	}
	async renameGroup(sectionId: string, name: string, signal?: AbortSignal): Promise<void> {
		await this.change(groups => { findGroup(groups, sectionId); return groups.map(group => group.sectionId === sectionId ? { ...group, name: validName(name) } : group); }, signal);
	}
	async setGroupAppearance(sectionId: string, patch: ISessionGroupAppearance): Promise<void> {
		const { icon, color } = patch;
		const hasIcon = Object.hasOwn(patch, 'icon');
		const hasColor = Object.hasOwn(patch, 'color');
		if (!isAppearanceId(icon) || !isAppearanceId(color)) throw new Error('Invalid session group appearance');
		await this.change(groups => {
			const group = groups.find(candidate => candidate.sectionId === sectionId);
			// The group can disappear in another window while the picker is open.
			if (!group || group.kind === 'comparison') return groups;
			const next = { icon: hasIcon ? icon : group.icon, color: hasColor ? color : group.color };
			if (next.icon === group.icon && next.color === group.color) return groups;
			return groups.map(candidate => candidate === group ? { ...candidate, ...next } : candidate);
		});
	}
	async deleteGroup(sectionId: string, signal?: AbortSignal): Promise<() => Promise<void>> {
		let deleted: ISessionGroup;
		let index: number;
		await this.change(groups => {
			deleted = findGroup(groups, sectionId);
			index = groups.indexOf(deleted);
			return groups.filter(group => group !== deleted);
		}, signal);
		let restoredOnce = false;
		return () => this.change(groups => {
			if (restoredOnce || groups.some(group => group.sectionId === sectionId)) return groups;
			if (groups.length >= 100) throw new Error('Maximum session groups reached');
			const unavailable = new Set(groups.flatMap(group => group.sessionIds));
			const restored = {
				...deleted, sessionIds: deleted.sessionIds.filter(id =>
					!unavailable.has(id) && getSessionById(this.sessions, id)?.isArchived.get() !== true)
			};
			return [...groups.slice(0, index), restored, ...groups.slice(index)];
		}).then(() => { restoredOnce = true; });
	}
	async move(sessionId: string, destination: SessionGroupDestination, signal?: AbortSignal): Promise<void> {
		if (!sessionId) throw new Error('Session ID is required');
		await this.change(groups => {
			if (destination !== null && getSessionById(this.sessions, sessionId)?.isArchived.get() === true) throw new Error('Restore the archived task before assigning a group');
			if (typeof destination === 'string') {
				const target = findGroup(groups, destination);
				if (target.sessionIds.includes(sessionId)) return groups;
				if (target.sessionIds.length >= 1000) throw new Error('Maximum group membership reached');
			}
			const updated = groups.map(group => group.sectionId === destination
				? { ...group, sessionIds: [...group.sessionIds, sessionId] }
				: group.sessionIds.includes(sessionId) ? { ...group, sessionIds: group.sessionIds.filter(id => id !== sessionId) } : group);
			// Publish the new group and its first member in a single change.
			if (destination === null || typeof destination === 'string') return updated;
			if (updated.length >= 100) throw new Error('Maximum session groups reached');
			return [...updated, { sectionId: generateUuid(), name: validName(destination.newGroup), sessionIds: [sessionId] }];
		}, signal);
	}
	async reorder(sectionId: string, sessionIds: readonly string[], signal?: AbortSignal): Promise<void> {
		await this.change(groups => {
			const group = findGroup(groups, sectionId);
			if (sessionIds.length !== group.sessionIds.length || new Set(sessionIds).size !== sessionIds.length || sessionIds.some(id => !group.sessionIds.includes(id))) throw new Error('Include each assigned session exactly once');
			return groups.map(group => group.sectionId === sectionId ? { ...group, sessionIds: [...sessionIds] } : group);
		}, signal);
	}
}
function isAppearanceId(value: unknown): boolean {
	return value === undefined || typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,127}$/.test(value);
}

function validName(name: string): string {
	if (!name.trim() || name.length > 128) throw new Error('Section name must contain 1–128 characters');
	return name.trim();
}
function findGroup(groups: readonly ISessionGroup[], sectionId: string): ISessionGroup {
	const group = groups.find(group => group.sectionId === sectionId);
	if (!group) throw new Error('Session group does not exist');
	return group;
}
