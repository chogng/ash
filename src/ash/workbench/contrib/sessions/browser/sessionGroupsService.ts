import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { getSessionById, ISessionsManagementService } from '../common/sessionsManagement.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../base/common/observable.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../../services/sessions/browser/sessionSectionOrderService.js';
import { resolveSectionOrder } from '../../../services/sessions/common/sessionsListStorage.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize } from '../../../../nls.js';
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
	readonly parentId?: string;
	readonly createdAt?: number;
	readonly childOrder?: readonly string[];
	readonly sessionIds: readonly string[];
}

export type SessionGroupDestination = string | null | { readonly newGroup: string; readonly parentId?: string; };

export interface ISessionGroupPlacement {
	readonly siblingId: string;
	readonly position: 'before' | 'after';
}

/** Profile presentation state; session lifecycle and history remain in the product backend. */
export interface ISessionGroupsService {
	readonly _serviceBrand: undefined;
	getGroups(): readonly ISessionGroup[];
	getTree(mode: string): SessionGroupTree;
	readonly onDidChange: import('../../../../base/common/event.js').Event<void>;
	createGroup(name: string, signal?: AbortSignal, kind?: ISessionGroup['kind'], parentId?: string): Promise<ISessionGroup>;
	moveGroup(sectionId: string, parentId: string | undefined, placement?: ISessionGroupPlacement): Promise<void>;
	renameGroup(sectionId: string, name: string, signal?: AbortSignal): Promise<void>;
	/** Omitted fields retain their values. An explicit undefined clears a field. */
	setGroupAppearance(sectionId: string, patch: ISessionGroupAppearance): Promise<void>;
	deleteGroup(sectionId: string, signal?: AbortSignal): Promise<void | (() => Promise<void>)>;
	move(sessionId: string, destination: SessionGroupDestination, signal?: AbortSignal): Promise<void>;
	reorder(sectionId: string, sessionIds: readonly string[], signal?: AbortSignal): Promise<void>;
}
export const ISessionGroupsService = createServiceIdentifier<ISessionGroupsService>('sessionGroupsService');
const STORAGE_KEY = 'sessions.groups';

/**
 * A snapshot shared by the sidebar and destination menus. Top-level order belongs
 * to the sidebar mode. Each parent owns its children's order across modes.
 */
export class SessionGroupTree {
	private readonly byId = new Map<string, ISessionGroup>();
	private readonly children = new Map<string | undefined, ISessionGroup[]>();

	constructor(groups: readonly ISessionGroup[], order?: ISessionSectionOrderService, mode = 'chat') {
		for (const group of groups) this.byId.set(group.sectionId, group);
		for (const group of groups) {
			const parentId = group.parentId && this.byId.has(group.parentId) ? group.parentId : undefined;
			const siblings = this.children.get(parentId) ?? [];
			siblings.push(group);
			this.children.set(parentId, siblings);
		}
		for (const [parentId, siblings] of this.children) {
			siblings.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
			const ids = siblings.map(group => group.sectionId);
			const ordered = parentId !== undefined
				? resolveSectionOrder(this.byId.get(parentId)?.childOrder ?? [], ids)
				: order?.getOrder(mode, ids.map(getSessionGroupSectionId)).map(id => getSessionGroupIdOfSection(id)!) ?? ids;
			this.children.set(parentId, ordered.map(id => this.byId.get(id)!));
		}
	}

	getSubgroups(parentId?: string): readonly ISessionGroup[] {
		return this.children.get(parentId) ?? [];
	}

	getPath(id: string): ISessionGroup[] {
		const path: ISessionGroup[] = [];
		let group = this.byId.get(id);
		while (group && !path.includes(group)) {
			path.unshift(group);
			group = group.parentId ? this.byId.get(group.parentId) : undefined;
		}
		return path;
	}

	getSubtree(id: string): ISessionGroup[] {
		const group = this.byId.get(id);
		return group ? [group, ...this.getSubgroups(id).flatMap(child => this.getSubtree(child.sectionId))] : [];
	}

	canMove(id: string, parentId: string | undefined): boolean {
		const group = this.byId.get(id);
		return !!group && !group.kind && (parentId === undefined || this.byId.has(parentId)
			&& !this.byId.get(parentId)?.kind && !this.getPath(parentId).includes(group));
	}

	getDestinations(sessionId?: string) {
		const available = this.getSubgroups().flatMap(root => this.getSubtree(root.sectionId)).filter(group => !group.kind);
		const current = sessionId ? available.find(group => group.sessionIds.includes(sessionId))?.sectionId ?? null : null;
		return { available, current };
	}

	getLabel(id: string): string {
		return this.getPath(id).map(group => group.name).join(' › ');
	}
}

export class SessionGroupsService extends Disposable implements ISessionGroupsService {
	declare readonly _serviceBrand: undefined;
	private readonly state = observableValue<readonly ISessionGroup[]>(this, []);
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private stored: string | undefined;
	private pending: Promise<void> = Promise.resolve();

	constructor(storage: IStorageService, sessions: ISessionsManagementService);
	constructor(storage: IStorageService, sessions: ISessionsManagementService, order: ISessionSectionOrderService);
	constructor(
		@IStorageService private readonly storage: IStorageService,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionSectionOrderService private readonly order: ISessionSectionOrderService = new SessionSectionOrderService(storage),
	) {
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
	getTree(mode: string): SessionGroupTree { return new SessionGroupTree(this.getGroups(), this.order, mode); }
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
			if (group.createdAt !== undefined && !Number.isFinite(group.createdAt)) throw new Error('Invalid saved group creation time');
			if (group.childOrder !== undefined && (!Array.isArray(group.childOrder) || group.childOrder.some(id => typeof id !== 'string'))) throw new Error('Invalid saved subgroup order');
			if (!isAppearanceId(group.icon) || !isAppearanceId(group.color)) throw new Error('Invalid saved session group appearance');
			for (const id of group.sessionIds) {
				if (typeof id !== 'string' || !id || sessions.has(id)) throw new Error('Invalid saved session group membership');
				sessions.add(id);
			}
		}
		// An older client can remove a parent without updating its children.
		// Keep the conversations reachable even if a saved link is missing or cyclic.
		const tree = new SessionGroupTree(groups);
		const restored = groups.map((group: ISessionGroup) => group.parentId !== undefined && !tree.canMove(group.sectionId, group.parentId)
			? { ...group, parentId: undefined } : group);
		this.stored = raw;
		this.state.set(restored);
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
	async createGroup(name: string, signal?: AbortSignal, kind?: ISessionGroup['kind'], parentId?: string): Promise<ISessionGroup> {
		let group!: ISessionGroup;
		await this.change(groups => {
			group = newGroup(groups, name, [], parentId, kind);
			return [...groups, group];
		}, signal);
		return group;
	}
	async moveGroup(sectionId: string, parentId: string | undefined, placement?: ISessionGroupPlacement): Promise<void> {
		await this.change(groups => {
			const tree = new SessionGroupTree(groups);
			if (!tree.canMove(sectionId, parentId)) return groups;
			const source = findGroup(groups, sectionId);
			if (source.parentId === parentId && !placement) return groups;
			const order = tree.getSubgroups(parentId).map(group => group.sectionId).filter(id => id !== sectionId);
			const index = placement ? order.indexOf(placement.siblingId) : 0;
			if (index < 0) return groups;
			order.splice(index + (placement?.position === 'after' ? 1 : 0), 0, sectionId);
			return groups.map(group => {
				if (group === source) return { ...group, parentId };
				if (group.sectionId === parentId) return { ...group, childOrder: order };
				if (group.sectionId === source.parentId && group.childOrder) {
					return { ...group, childOrder: group.childOrder.filter(id => id !== sectionId) };
				}
				return group;
			});
		});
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
		let deleted: { group: ISessionGroup; index: number; }[];
		await this.change(groups => {
			findGroup(groups, sectionId);
			const subtree = new Set(new SessionGroupTree(groups).getSubtree(sectionId));
			deleted = groups.flatMap((group, index) => subtree.has(group) ? [{ group, index }] : []);
			return groups.filter(group => !subtree.has(group));
		}, signal);
		let restoredOnce = false;
		return () => this.change(groups => {
			if (restoredOnce || groups.some(group => group.sectionId === sectionId)) return groups;
			if (groups.length + deleted.length > 100) throw new Error('Maximum session groups reached');
			const unavailable = new Set(groups.flatMap(group => group.sessionIds));
			const restored = [...groups];
			const ids = new Set([...groups, ...deleted.map(entry => entry.group)].map(group => group.sectionId));
			for (const { group, index } of deleted) {
				restored.splice(index, 0, {
					...group,
					parentId: group.parentId && ids.has(group.parentId) ? group.parentId : undefined,
					sessionIds: group.sessionIds.filter(id => !unavailable.has(id) && getSessionById(this.sessions, id)?.isArchived.get() !== true),
				});
			}
			return restored;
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
			return destination !== null && typeof destination === 'object'
				? [...updated, newGroup(updated, destination.newGroup, [sessionId], destination.parentId)]
				: updated;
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
function newGroup(groups: readonly ISessionGroup[], name: string, sessionIds: string[], parentId?: string, kind?: ISessionGroup['kind']): ISessionGroup {
	if (groups.length >= 100) throw new Error('Maximum session groups reached');
	if (parentId !== undefined && (kind || findGroup(groups, parentId).kind)) throw new Error('Invalid parent group');
	// Two creations may fall in the same millisecond.
	const createdAt = Math.max(Date.now(), ...groups.map(group => (group.createdAt ?? 0) + 1));
	return { sectionId: generateUuid(), name: validName(name), createdAt, ...(kind && { kind }), ...(parentId && { parentId }), sessionIds };
}

function isAppearanceId(value: unknown): boolean {
	return value === undefined || typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,127}$/.test(value);
}

export function validateSessionGroupName(name: string): string | undefined {
	const length = name.trim().length;
	return length > 0 && length <= 128 ? undefined : localize('sessions.list.invalidGroup', 'Enter a name with 1 to 128 characters.');
}

function validName(name: string): string {
	const error = validateSessionGroupName(name);
	if (error) throw new Error(error);
	return name.trim();
}

function findGroup(groups: readonly ISessionGroup[], sectionId: string): ISessionGroup {
	const group = groups.find(group => group.sectionId === sectionId);
	if (!group) throw new Error('Session group does not exist');
	return group;
}
