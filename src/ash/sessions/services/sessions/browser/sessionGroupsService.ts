import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { isRecord } from '../../../../base/common/types.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

export interface SessionGroup {
	readonly sectionId: string;
	readonly name: string;
	readonly kind?: 'comparison';
	readonly sessionIds: readonly string[];
	readonly icon?: string;
	readonly color?: string;
}

/** Profile presentation state; session lifecycle and history remain in the product backend. */
export interface ISessionGroupsService {
	readonly groups: readonly SessionGroup[];
	readonly onDidChange: import('../../../../base/common/event.js').Event<void>;
	create(name: string, signal?: AbortSignal, kind?: SessionGroup['kind']): Promise<SessionGroup>;
	rename(sectionId: string, name: string, signal?: AbortSignal): Promise<void>;
	setGroupAppearance(sectionId: string, property: 'icon' | 'color', value: string | undefined): Promise<void>;
	delete(sectionId: string, signal?: AbortSignal): Promise<void | (() => Promise<void>)>;
	move(sessionId: string, sectionId: string | null, signal?: AbortSignal): Promise<void>;
	reorder(sectionId: string, sessionIds: readonly string[], signal?: AbortSignal): Promise<void>;
}
export const ISessionGroupsService = createServiceIdentifier<ISessionGroupsService>('sessionGroupsService');
const STORAGE_KEY = 'sessions.groups';

export class SessionGroupsService extends Disposable implements ISessionGroupsService {
	private readonly state = observableValue<readonly SessionGroup[]>(this, []);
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
		const archived = new Set(this.sessions.sessions.filter(session => session.status === 'archived').map(session => session.sessionId));
		if (this.groups.some(group => group.sessionIds.some(id => archived.has(id)))) {
			void this.change(groups => groups.map(group => ({ ...group, sessionIds: group.sessionIds.filter(id => !archived.has(id)) }))).catch(onUnexpectedError);
		}
	}
	get groups(): readonly SessionGroup[] { return this.state.get(); }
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
		this.state.set(groups as SessionGroup[]);
		this.changed.fire();
	}
	private async change(update: (groups: readonly SessionGroup[]) => readonly SessionGroup[], signal?: AbortSignal): Promise<void> {
		// Serialize writes within the window and read storage anew to incorporate other windows.
		const next = this.pending.then(async () => {
			this.assertNotDisposed();
			if (signal) throwIfCancelled(signal);
			this.reload();
			const groups = update(this.groups);
			if (groups === this.groups) return;
			this.storage.store(STORAGE_KEY, JSON.stringify(groups), StorageScope.PROFILE, StorageTarget.USER);
			this.reload();
			await this.storage.flush();
		});
		this.pending = next.catch(() => { });
		await next;
	}
	async create(name: string, signal?: AbortSignal, kind?: SessionGroup['kind']): Promise<SessionGroup> {
		const group: SessionGroup = { sectionId: generateUuid(), name: validName(name), ...(kind ? { kind } : {}), sessionIds: [] };
		await this.change(groups => {
			if (groups.length >= 100) throw new Error('Maximum session groups reached');
			return [...groups, group];
		}, signal);
		return group;
	}
	async rename(sectionId: string, name: string, signal?: AbortSignal): Promise<void> {
		await this.change(groups => { findGroup(groups, sectionId); return groups.map(group => group.sectionId === sectionId ? { ...group, name: validName(name) } : group); }, signal);
	}
	async setGroupAppearance(sectionId: string, property: 'icon' | 'color', value: string | undefined): Promise<void> {
		if (!isAppearanceId(value)) throw new Error('Invalid session group appearance');
		await this.change(groups => {
			const group = groups.find(candidate => candidate.sectionId === sectionId);
			// The group can disappear in another window while the picker is open.
			if (!group || group.kind === 'comparison' || group[property] === value) return groups;
			return groups.map(candidate => candidate === group ? { ...candidate, [property]: value } : candidate);
		});
	}
	async delete(sectionId: string, signal?: AbortSignal): Promise<() => Promise<void>> {
		let deleted: SessionGroup;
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
			for (const session of this.sessions.sessions) {
				if (session.status === 'archived') unavailable.add(session.sessionId);
			}
			const restored = { ...deleted, sessionIds: deleted.sessionIds.filter(id => !unavailable.has(id)) };
			return [...groups.slice(0, index), restored, ...groups.slice(index)];
		}).then(() => { restoredOnce = true; });
	}
	async move(sessionId: string, sectionId: string | null, signal?: AbortSignal): Promise<void> {
		if (!sessionId) throw new Error('Session ID is required');
		await this.change(groups => {
			if (sectionId !== null && this.sessions.sessions.some(session => session.sessionId === sessionId && session.status === 'archived')) throw new Error('Restore the archived task before assigning a group');
			if (sectionId !== null) {
				const target = findGroup(groups, sectionId);
				if (target.sessionIds.includes(sessionId)) return groups;
				if (target.sessionIds.length >= 1000) throw new Error('Maximum group membership reached');
			}
			return groups.map(group => ({ ...group, sessionIds: [...group.sessionIds.filter(id => id !== sessionId), ...(group.sectionId === sectionId ? [sessionId] : [])] }));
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
function findGroup(groups: readonly SessionGroup[], sectionId: string): SessionGroup {
	const group = groups.find(group => group.sectionId === sectionId);
	if (!group) throw new Error('Session group does not exist');
	return group;
}
