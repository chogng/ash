import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { derived, observableSignalFromEvent, observableValue, type IObservable, type IReader } from '../../../../base/common/observable.js';
import { extUri } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { observeArtifactSessionBindings, readArtifactSessionBindings, type ArtifactSessionBinding } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISession } from '../../../../workbench/services/sessions/common/session.js';

function canRestore(session: ISession | undefined, binding: ArtifactSessionBinding, reader?: IReader): boolean {
	return session?.sessionId === binding.sessionId && !session.isArchived.read(reader)
		&& session.chats.read(reader).some(chat => chat.threadId === binding.threadId && !chat.isArchived.read(reader));
}

/** Only the visible document needs catalog lookups. A missing page or a failed read cannot prove deletion. */
export function observeArtifactChats(accessor: ServicesAccessor) {
	const bindings = observeArtifactSessionBindings(accessor.get(IStorageService));
	const sessions = accessor.get(ISessionsManagementService);
	const changed = observableSignalFromEvent(sessions, sessions.onDidChangeSessions);
	const ready = observableSignalFromEvent(sessions, sessions.onDidChange).map(() => sessions.primaryCatalogReady);
	const lookups = new Map<string, IObservable<ISession | undefined | 'pending'>>();
	function readUnlisted(id: string) {
		const result = observableValue<ISession | undefined | 'pending'>(sessions, 'pending');
		async function check() {
			try {
				result.set(await sessions.readCatalog(id));
			} catch {
				// A disconnected host can fail even before it returns a promise. Retry on explicit open.
			}
		}
		void check();
		return result;
	}
	function lookup(id: string) {
		const listed = changed.map(() => sessions.getSession(id));
		const snapshot = derived(reader => !listed.read(reader) && ready.read(reader) ? readUnlisted(id) : undefined);
		return derived(reader => {
			const session = listed.read(reader);
			if (session) return session;
			const check = snapshot.read(reader);
			return check ? check.read(reader) : 'pending';
		});
	}
	return (resource: URI, reader: IReader) => {
		const candidates = bindings.read(reader).get(resource);
		for (const id of lookups.keys()) {
			if (!candidates?.some(binding => binding.sessionId === id)) lookups.delete(id);
		}
		return !!candidates?.some(binding => {
			let value = lookups.get(binding.sessionId);
			if (!value) lookups.set(binding.sessionId, value = lookup(binding.sessionId));
			const session = value.read(reader);
			return session === 'pending' || canRestore(session, binding, reader);
		});
	};
}

/** Prefer the selected thread, then the most recently viewed thread, across all sessions for this resource. */
export async function resolveArtifactChat(accessor: ServicesAccessor, resource: URI, current: { sessionId: string; threadId: string; } | undefined, signal?: AbortSignal): Promise<ArtifactSessionBinding | undefined> {
	const storage = accessor.get(IStorageService);
	const sessions = accessor.get(ISessionsManagementService);
	const view = accessor.get(ISessionsService);
	const revision = view.navigationRevision;
	const rank = (binding: ArtifactSessionBinding) => current?.sessionId === binding.sessionId && current.threadId === binding.threadId
		? Infinity : view.getLastViewedAt(binding) ?? 0;
	const links = () => readArtifactSessionBindings(storage).filter(binding => extUri.isEqual(binding.resource, resource));
	const candidates = links();
	candidates.sort((a, b) => rank(b) - rank(a));
	const records = new Map<string, Promise<ISession | undefined>>();
	let failure: unknown;
	for (const binding of candidates) {
		let session: ISession | undefined;
		try {
			let record = records.get(binding.sessionId);
			if (!record) {
				record = sessions.readCatalog(binding.sessionId);
				records.set(binding.sessionId, record);
			}
			session = await record;
		} catch (error) {
			if (isCancellationError(error)) throw error;
			failure ??= error;
		}
		if (signal?.aborted || view.navigationRevision !== revision) throw new CancellationError();
		if (canRestore(session, binding)) return binding;
	}
	if (failure) throw failure;
	// A new link may have replaced an unavailable one while the catalog was being read.
	if (candidates.length) {
		const ids = new Set(candidates.map(binding => binding.bindingId));
		const latest = links();
		if (latest.length !== candidates.length || latest.some(binding => !ids.has(binding.bindingId))) throw new CancellationError();
	}
	return undefined;
}
