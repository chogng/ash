import { sessionBucket } from './sessionsListHelpers.js';
import type { SessionBucket } from './sessionsListCommon.js';
import type { SessionsWindowChats } from './sessionsWindowChats.js';
import type { SessionsCatalogRow, SessionsCatalogSnapshot } from './sessionsCatalogList.js';
import { Event } from '../../../../../base/common/event.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { workspaceFolderKey } from '../chat/sessionWorkspaceProjects.js';
import type { URI } from '../../../../../base/common/uri.js';
import type { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { sessionFileWorkspaces, sessionWorkspaceUri, type ISession } from '../../../../services/sessions/common/session.js';

type WorkspacePick = URI | 'none';
interface WindowScope {
	readonly workspace?: WorkspacePick;
	readonly environment?: SessionBucket;
}

function environmentOf(session: ISession): SessionBucket {
	return sessionBucket(session, 'environment', undefined, undefined);
}

/** Editor folders are authoritative. An Agents window projects the selected session into
 * Explorer, so only an explicit pick may narrow its list. Picks are local to the window. */
export class SessionsWindowScopeController {
	private readonly pick = observableValue<WindowScope>(this, {});
	readonly onDidChange: Event<void>;

	constructor(private readonly workspace?: Pick<IWorkspaceContextService, 'getWorkspace' | 'onDidChangeWorkspace' | 'onDidChangeWorkspaceFolders'>, private readonly chats?: SessionsWindowChats) {
		this.onDidChange = Event.any(
			Event.map(this.pick.onDidChange, () => undefined),
			chats?.onDidChange ?? Event.None,
			workspace ? Event.map(workspace.onDidChangeWorkspace, () => undefined) : Event.None,
			workspace ? Event.map(workspace.onDidChangeWorkspaceFolders, () => undefined) : Event.None,
		);
	}

	get fixed(): boolean { return !!this.workspace?.getWorkspace().folders.length; }
	get selected(): WorkspacePick | undefined { return this.fixed ? undefined : this.pick.get().workspace; }

	get environment(): SessionBucket | undefined { return this.pick.get().environment; }
	get filtered(): boolean { return !!this.selected || !!this.environment; }

	selectEnvironment(environment: SessionBucket | undefined, sessions: readonly ISession[]): void {
		const workspace = this.selected;
		const incompatible = environment && workspace && workspace !== 'none' && !sessions.some(session =>
			environmentOf(session).id === environment.id && sessionFileWorkspaces(session, session.workspace.get())
				.some(folder => workspaceFolderKey(sessionWorkspaceUri(folder)) === workspaceFolderKey(workspace)));
		this.pick.set({ environment, workspace: incompatible ? undefined : workspace });
	}

	reset(): (() => void) | undefined {
		if (!this.filtered) return undefined;
		const previous = this.pick.get();
		const cleared = {};
		this.pick.set(cleared);
		return () => {
			if (this.pick.get() === cleared) this.pick.set(previous);
		};
	}

	environments(sessions: readonly ISession[]): readonly SessionBucket[] {
		const options = new Map<string, SessionBucket>();
		for (const session of sessions) {
			const bucket = environmentOf(session);
			options.set(bucket.id, bucket);
		}
		if (this.environment && !options.has(this.environment.id)) options.set(this.environment.id, this.environment);
		return [...options.values()].sort((a, b) => a.label.localeCompare(b.label));
	}

	select(resource: WorkspacePick | undefined): void {
		if (!this.fixed) this.pick.set({ workspace: resource, environment: this.environment });
	}

	matchesEnvironment(session: ISession): boolean {
		return !this.environment || environmentOf(session).id === this.environment.id;
	}

	options(sessions: readonly ISession[]): ReadonlyMap<string, URI> {
		const folders = new Map<string, URI>();
		for (const session of sessions) {
			if (!this.matchesEnvironment(session)) continue;
			for (const folder of sessionFileWorkspaces(session, session.workspace.get())) {
				const resource = sessionWorkspaceUri(folder);
				folders.set(workspaceFolderKey(resource), resource);
			}
		}
		if (this.selected && this.selected !== 'none') folders.set(workspaceFolderKey(this.selected), this.selected);
		return folders;
	}

	/** Filter the projection only. Project membership and the underlying catalog stay intact. */
	filterCatalog(snapshot: SessionsCatalogSnapshot, resolve: (id: string) => ISession | undefined): SessionsCatalogSnapshot {
		if (!this.filtered && !this.fixed) return snapshot;
		const matches = (row: SessionsCatalogRow) => {
			const session = row.sessionId && resolve(row.sessionId);
			return !!session && this.includes(session);
		};
		return {
			...snapshot,
			forkEntries: snapshot.forkEntries?.filter(matches),
			sections: snapshot.sections.map(section => ({
				...section, rows: section.rows.filter(matches),
				projects: section.projects.map(project => ({ ...project, rows: project.rows.filter(matches) }))
					.filter(project => project.rows.length > 0),
			})).filter(section => section.rows.length || section.projects.length),
		};
	}

	includesDraft(id: string, owner: { getDraftSession(id: string): ISession | undefined; }): boolean {
		if (!this.filtered && !this.fixed) return true;
		const draft = owner.getDraftSession(id);
		return !!draft && this.includes(draft);
	}

	includes(session: ISession): boolean {
		if (!this.matchesEnvironment(session)) return false;
		const folders = this.workspace?.getWorkspace().folders;
		const selected = this.selected;
		if (!folders?.length && !selected) return true;
		const workspaces = sessionFileWorkspaces(session, session.workspace.get());
		if (selected === 'none') return !workspaces.length;
		if (!workspaces.length && folders?.length) return !!session.composer || !!this.chats?.isOwn(session.sessionId);
		return workspaces.some(folder => {
			const key = workspaceFolderKey(sessionWorkspaceUri(folder));
			return folders?.length ? folders.some(root => workspaceFolderKey(root.uri) === key)
				: !!selected && workspaceFolderKey(selected) === key;
		});
	}
}
