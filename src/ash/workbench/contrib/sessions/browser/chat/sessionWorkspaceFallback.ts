import { basename } from '../../../../../base/common/resources.js';
import { selectionFromResource, type SessionExecutionTarget } from '../../../../services/sessions/common/workspaceSelection.js';
import { sessionWorkspaceUri } from '../../../../services/sessions/common/session.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';

/** Supplies workspace choices from the current host's active Session catalog. */
export class SessionWorkspaceFallback {
	constructor(@ISessionsManagementService private readonly sessions: ISessionsManagementService) { }

	getWorkspaces(
		providerId: string | undefined,
		known: Set<string>,
		accepts: (target: SessionExecutionTarget) => boolean,
	): readonly { readonly label: string; readonly target: SessionExecutionTarget; }[] {
		const candidates = this.sessions.sessions
			.filter(session => session.isArchived.get() === false && session.providerId === providerId)
			.map(session => ({
				workspace: session.workspace.get(),
				lastActivity: session.chats.get().reduce((latest, chat) => Math.max(latest, chat.updatedAt.get()?.getTime() ?? 0), session.management.get()?.statusChangedAtUnixMs ?? 0),
			}))
			.sort((a, b) => b.lastActivity - a.lastActivity);
		return candidates.flatMap(({ workspace }) => {
			if (!workspace || workspace.runtime) return [];
			const resource = sessionWorkspaceUri(workspace);
			const key = resource.toString();
			if (known.has(key)) return [];
			let target: SessionExecutionTarget;
			try { target = selectionFromResource(resource); }
			catch { return []; }
			if (!accepts(target)) return [];
			known.add(key);
			return [{ label: basename(resource) || workspace.root, target }];
		});
	}
}
