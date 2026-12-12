import { equals } from '../../../../base/common/arrays.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, observableSignalFromEvent, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IAutomationService } from '../../../../workbench/services/automation/common/automationService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { isInlineFollowUp, type ISession, type SessionId, type ThreadId } from '../../../../workbench/services/sessions/common/session.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { IProjectsViewService } from '../../projects/browser/projectsViewService.js';

export type SearchCategory = 'all' | 'sessions' | 'projects' | 'scheduled' | 'bots';
export type SearchTarget =
	| { readonly kind: 'draft'; readonly id: string; }
	| { readonly kind: 'session'; readonly sessionId: SessionId; readonly threadId: ThreadId; readonly chat?: true; }
	| { readonly kind: 'archivedSession'; readonly sessionId: SessionId; }
	| { readonly kind: 'project'; readonly id: string; }
	| { readonly kind: 'automation'; readonly id: string; }
	| { readonly kind: 'contributed'; readonly open: () => Promise<void>; }
	| { readonly kind: 'newSession'; }
	| { readonly kind: 'projects'; };

export interface SearchResult {
	readonly id: string;
	readonly category: Exclude<SearchCategory, 'all'> | 'actions';
	readonly title: string;
	readonly description?: string;
	readonly icon: ThemeIcon;
	readonly target: SearchTarget;
	readonly startsArchivedSection?: true;
}

export interface SearchState {
	readonly query: string;
	readonly category: SearchCategory;
	readonly results: readonly SearchResult[];
	readonly loading: boolean;
	readonly error: string | undefined;
}

/** Owns only this search's query and category. Results project the domain catalogues. */
export class SessionsSearchModel extends Disposable {
	private readonly query = observableValue(this, '');
	private readonly category = observableValue<SearchCategory>(this, 'all');
	private readonly error = observableValue<string | undefined>(this, undefined);
	private readonly refreshingSources = observableValue(this, false);
	readonly state;

	constructor(
		sourceResults: IObservable<readonly SearchResult[]>,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@IProjectsViewService private readonly projects: IProjectsViewService,
		@IAutomationService private readonly automations: IAutomationService,
		@IGitHubService github: IGitHubService,
	) {
		super();
		const sessionsChanged = observableSignalFromEvent(this, sessions.onDidChange);
		const history = observableValue<{ hits: readonly ISession[]; loading: boolean; error?: string; }>(this, { hits: [], loading: false });
		if (sessions.searchSessions) {
			const pending = this._register(new MutableDisposable());
			const scheduler = this._register(new RunOnceScheduler(() => {
				const request = new AbortController();
				pending.value = toDisposable(() => request.abort());
				void sessions.searchSessions!(this.query.get(), request.signal).then(hits => {
					if (!request.signal.aborted) history.set({ hits, loading: false });
				}, () => {
					if (!request.signal.aborted) history.set({
						hits: [], loading: false, error: localize('sessions.search.historyFailed', 'Could not search the conversation history.'),
					});
				});
			}, 120));
			this._register(autorun(reader => {
				const category = this.category.read(reader);
				const text = this.query.read(reader).trim();
				scheduler.cancel();
				pending.clear();
				const loading = !!text && (category === 'all' || category === 'sessions');
				history.set({ hits: [], loading });
				if (loading) scheduler.schedule();
			}));
		}
		const pullRequestsChanged = observableSignalFromEvent(this, github.onDidChange);
		const pullRequestNumber = derived(reader => {
			const category = this.category.read(reader);
			if (category !== 'all' && category !== 'sessions') return undefined;
			const match = /^#?(\d+)$/u.exec(this.query.read(reader).trim());
			const number = Number(match?.[1]);
			return Number.isSafeInteger(number) && number > 0 ? number : undefined;
		});
		const pullRequestWatch = this._register(new MutableDisposable());
		let watched: SessionId[] = [];
		this._register(autorun(reader => {
			const searchingPullRequests = pullRequestNumber.read(reader) !== undefined;
			if (searchingPullRequests) sessionsChanged.read(reader);
			// Resolve links even when the Code sidebar is hidden. Keep the same watch as the number changes.
			const ids = searchingPullRequests ? sessions.sessions.filter(session => session.kind === 'code').map(session => session.sessionId).sort() : [];
			if (equals(watched, ids)) return;
			watched = ids;
			pullRequestWatch.value = ids.length ? github.watchSessionPullRequests(ids) : undefined;
		}));
		this.state = derived<SearchState>(reader => {
			sessionsChanged.read(reader);
			const query = this.query.read(reader);
			const category = this.category.read(reader);
			const projectState = projects.state.read(reader);
			const schedules = automations.automations.read(reader);
			const scheduleState = automations.catalogueState.read(reader);
			const contributed = sourceResults.read(reader);
			const number = pullRequestNumber.read(reader);
			if (number !== undefined) pullRequestsChanged.read(reader);
			const remote = history.read(reader);
			const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
			const results: SearchResult[] = [];
			const archived: SearchResult[] = [];
			const addResult = (result: SearchResult, destination = results, pullRequests?: string): void => {
				if (category !== 'all' && result.category !== category) return;
				if (pullRequests) {
					destination.push({ ...result, description: [result.description, pullRequests].filter(Boolean).join(' · ') });
				} else if (words.every(word => `${result.title} ${result.description ?? ''}`.toLocaleLowerCase().includes(word))) {
					destination.push(result);
				}
			};
			for (const result of contributed) {
				if (result.category !== 'bots') addResult(result);
			}
			for (const draft of sessions.untitledSessions) {
				addResult({
					id: `draft:${draft.untitledSessionId}`, category: 'sessions',
					title: draft.title.trim() || localize('chat.sessions.new', 'New Session'),
					description: localize('sessions.history.draft', 'Draft'),
					icon: Lxicon.chat, target: { kind: 'draft', id: draft.untitledSessionId },
				});
			}
			for (const session of sessions.sessions) {
				if (session.kind === 'chat') { continue; }
				const matchingPullRequests = number === undefined ? undefined : github.getSessionPullRequests(session.sessionId)
					.filter(request => request.number === number)
					.map(request => `${request.owner}/${request.repo} #${request.number}`).join(' · ');
				if (session.status === 'archived') {
					const root = session.chats.find(thread => thread.origin.type === 'root');
					addResult({
						id: root ? `session:${session.sessionId}:${root.threadId}` : `archived:${session.sessionId}`,
						category: 'sessions', title: session.title.trim() || localize('chat.sessions.new', 'New Session'),
						description: session.providerLabel, icon: Lxicon.chat,
						target: { kind: 'archivedSession', sessionId: session.sessionId },
					}, archived, matchingPullRequests);
					continue;
				}
				const activeThreads = session.chats.filter(thread => thread.status === 'active' && !isInlineFollowUp(thread.origin));
				// A PR links to the session. Open its primary conversation without repeating the match for every thread.
				const primary = matchingPullRequests && (activeThreads.find(thread => thread.threadId === session.sessionId)
					?? activeThreads.find(thread => thread.origin.type === 'root') ?? activeThreads[0]);
				for (const thread of activeThreads) {
					addResult({
						id: `session:${session.sessionId}:${thread.threadId}`, category: 'sessions',
						title: (thread.origin.type === 'root' ? session.title : thread.title || session.title).trim() || localize('chat.sessions.new', 'New Session'),
						description: [session.providerLabel, thread.origin.type !== 'root' ? session.title : undefined].filter(Boolean).join(' · '),
						icon: Lxicon.chat, target: { kind: 'session', sessionId: session.sessionId, threadId: thread.threadId },
					}, results, thread === primary ? matchingPullRequests : undefined);
				}
			}
			// Message matches need not contain the query in their label. Prefer any exact local thread match.
			const matched = new Set([...results, ...archived].flatMap(({ target }) =>
				target.kind === 'session' || target.kind === 'archivedSession' ? [target.sessionId] : []));
			const contributedIds = new Set(results.map(result => result.id));
			for (const session of remote.hits) {
				const id = session.sessionId;
				if (matched.has(id) || session.kind === 'chat' && (session.backendSessionId || contributedIds.has(`ash:${id}`))) continue;
				const active = session.chats.filter(thread => thread.status === 'active' && !isInlineFollowUp(thread.origin));
				const thread = active.find(thread => thread.title && words.every(word => thread.title!.toLocaleLowerCase().includes(word)))
					?? active.find(thread => thread.origin.type === 'root') ?? active[0];
				const isArchived = session.status === 'archived';
				if (!thread && !isArchived) continue;
				matched.add(id);
				(isArchived ? archived : results).push({
					id: isArchived ? `archived:${id}` : `session:${id}:${thread!.threadId}`,
					category: 'sessions', title: thread?.title?.trim() || session.title.trim() || localize('chat.sessions.new', 'New Session'),
					description: session.providerLabel, icon: Lxicon.chat,
					target: isArchived ? { kind: 'archivedSession', sessionId: id }
						: { kind: 'session', sessionId: id, threadId: thread!.threadId, ...(session.kind === 'chat' && { chat: true as const }) },
				});
			}
			for (const project of projectState.projects) {
				if (!project.archived) {
					addResult({
						id: `project:${project.id}`, category: 'projects', title: project.name,
						icon: Lxicon.projects, target: { kind: 'project', id: project.id },
					});
				}
			}
			if (projectState.message) {
				addResult({
					id: 'projects:retry', category: 'projects',
					title: localize('sessions.search.projectsFailed', 'Could not load projects'),
					description: localize('sessions.search.projectsRetry', 'Open Projects to try again'),
					icon: Lxicon.warning, target: { kind: 'projects' },
				});
			}
			for (const plan of schedules) {
				addResult({
					id: `automation:${plan.id}`, category: 'scheduled', title: plan.name,
					description: plan.target.directory, icon: Lxicon.history,
					target: { kind: 'automation', id: plan.id },
				});
			}
			for (const result of contributed) {
				if (result.category === 'bots') addResult(result);
			}
			addResult({ id: 'action:newSession', category: 'actions', title: localize('chat.sessions.new', 'New Session'), icon: Lxicon.add, target: { kind: 'newSession' } });
			return {
				query, category,
				results: [...results, ...archived.map((result, index) => index === 0 ? { ...result, startsArchivedSection: true as const } : result)],
				loading: remote.loading || this.refreshingSources.read(reader) || sessions.state === 'loading' || projectState.loading || scheduleState === 'loading',
				error: remote.error ?? this.error.read(reader),
			};
		});
	}

	setQuery(value: string): void { this.query.set(value); }
	setCategory(value: SearchCategory): void { this.category.set(value); }

	async refresh(refreshSources: () => Promise<unknown>): Promise<void> {
		this.error.set(undefined);
		this.refreshingSources.set(true);
		const sources = refreshSources().finally(() => {
			if (!this.isDisposed) this.refreshingSources.set(false);
		});
		await Promise.all([sources, this.projects.reload(), this.automations.refresh().catch(() => {
			if (!this.isDisposed) { this.error.set(localize('sessions.search.schedulesFailed', 'Could not load tasks. Try opening Search again.')); }
		})]);
	}
}
