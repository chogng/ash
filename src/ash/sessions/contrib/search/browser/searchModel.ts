import { equals } from '../../../../base/common/arrays.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, observableSignalFromEvent, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IAutomationService } from '../../../../workbench/services/automation/common/automationService.js';
import { ISessionDraftsService } from '../../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { getSessionWorkspaceDisplayInfo } from '../../../../workbench/services/sessions/common/sessionWorkspaceDisplay.js';
import { getMainChat, getSessionWindowMode, isInlineFollowUp, type IChat, type ISession, type SessionId, type ThreadId } from '../../../../workbench/services/sessions/common/session.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { IChatListCatalog } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import { IProjectsViewService } from '../../../../workbench/contrib/sessions/browser/projects/projectsView.js';

function fold(text: string): string {
	const lower = text.toLowerCase();
	// Keep marks outside the combining diacritics block, including vowel signs in other scripts.
	return /[^\x00-\x7f]/.test(lower)
		? lower.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').normalize('NFC').replace(/ς/g, 'σ')
		: lower;
}

/** Query words may match different fields of the same conversation, in any order. */
class SearchQuery {
	private readonly words: readonly string[];

	constructor(pattern: string) {
		this.words = Array.from(new Set(fold(pattern).split(/\s+/u).filter(Boolean)));
	}

	matches(title: string, description?: string): boolean {
		if (!this.words.length) return true;
		const text = fold(description ? title + ' ' + description : title);
		return this.words.every(word => text.includes(word));
	}
}

export type SearchCategory = 'all' | 'chats' | 'sessions' | 'projects' | 'scheduled' | 'meetings' | 'bots';
export type SearchTarget =
	| { readonly kind: 'draft'; readonly id: string; }
	| { readonly kind: 'session'; readonly sessionId: SessionId; readonly threadId: ThreadId; readonly chat?: true; }
	| { readonly kind: 'archivedSession'; readonly sessionId: SessionId; }
	| { readonly kind: 'project'; readonly id: string; }
	| { readonly kind: 'automation'; readonly id: string; }
	| { readonly kind: 'contributed'; readonly sessionId?: SessionId; readonly open: () => Promise<void>; }
	| { readonly kind: 'newSession'; }
	| { readonly kind: 'projects'; };

export interface SearchResult {
	readonly id: string;
	readonly category: Exclude<SearchCategory, 'all'> | 'actions';
	readonly title: string;
	readonly description?: string;
	readonly updatedAt?: number;
	readonly icon: ThemeIcon;
	readonly target: SearchTarget;
	readonly startsArchivedSection?: true;
}

export interface SearchState {
	readonly scope: 'chat' | 'code';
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
		@IChatListCatalog chats: IChatListCatalog,
		@ISessionDraftsService draftService: Pick<ISessionDraftsService, '_serviceBrand' | 'drafts'>,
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
						hits: [], loading: false, error: localize('sessions.search.historyFailed', 'Could not search the session history.'),
					});
				});
			}, 120));
			const historyQuery = derived(reader => {
				const category = this.category.read(reader);
				return category === 'all' || category === 'chats' || category === 'sessions' ? this.query.read(reader).trim() : '';
			});
			this._register(autorun(reader => {
				const loading = !!historyQuery.read(reader);
				scheduler.cancel();
				pending.clear();
				history.set({ hits: [], loading });
				if (loading) scheduler.schedule();
			}));
		}
		const pullRequestsChanged = observableSignalFromEvent(this, github.onDidChange);
		const pullRequestNumber = derived(reader => {
			const category = this.category.read(reader);
			if (projects.state.read(reader).scope !== 'code' || category !== 'all' && category !== 'sessions') return undefined;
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
			const ids = searchingPullRequests ? sessions.sessions.filter(session => getSessionWindowMode(session) === 'code').map(session => session.sessionId).sort() : [];
			if (equals(watched, ids)) return;
			watched = ids;
			pullRequestWatch.value = ids.length ? github.watchSessionPullRequests(ids) : undefined;
		}));
		const projectNames = derived(reader => {
			const bySession = new Map<string, string>();
			const byExternalId = new Map<string, string>();
			const byId = new Map<string, string>();
			for (const project of projects.state.read(reader).projects) {
				if (project.archived) continue;
				byId.set(project.id, project.name);
				for (const id of project.sessionIds ?? []) bySession.set(id, [bySession.get(id), project.name].filter(Boolean).join(' · '));
				for (const id of project.externalConversationIds ?? []) byExternalId.set(id, project.name);
			}
			return { bySession, byExternalId, byId };
		});
		const chatResults = derived(reader => {
			const names = projectNames.read(reader);
			return chats.sources.flatMap(source => {
				const snapshot = source.snapshot.read(reader);
				const providerProjects = new Map(snapshot.projects?.map(project => [project.id, project.title]));
				return snapshot.entries.map((entry): SearchResult => ({
					id: entry.id, category: 'chats', title: entry.title, icon: entry.defaultIcon,
					description: (entry.sessionId && names.bySession.get(entry.sessionId))
						?? (entry.externalConversationId && names.byExternalId.get(entry.externalConversationId))
						?? (entry.projectId && providerProjects.get(entry.projectId)),
					updatedAt: entry.updatedAt ?? entry.createdAt,
					target: { kind: 'contributed', sessionId: entry.sessionId, open: () => entry.open(new AbortController().signal) },
				}));
			});
		});
		this.state = derived<SearchState>(reader => {
			sessionsChanged.read(reader);
			const query = this.query.read(reader);
			const projectState = projects.state.read(reader);
			const scope = projectState.scope;
			const chat = scope === 'chat';
			const requested = this.category.read(reader);
			const otherCategory = chat ? 'sessions' : 'chats';
			const category = requested === otherCategory ? 'all' : requested;
			const schedules = automations.automations.read(reader);
			const scheduleState = automations.catalogueState.read(reader);
			const contributed = sourceResults.read(reader);
			const number = pullRequestNumber.read(reader);
			if (number !== undefined) pullRequestsChanged.read(reader);
			const remote = history.read(reader);
			const pattern = new SearchQuery(query);
			const results: SearchResult[] = [];
			const archived: SearchResult[] = [];
			const addResult = (result: SearchResult, destination = results, pullRequests?: string): void => {
				if (result.category === otherCategory || category !== 'all' && result.category !== category) return;
				if (pullRequests) {
					destination.push({ ...result, description: [result.description, pullRequests].filter(Boolean).join(' · ') });
				} else if (pattern.matches(result.title, result.description)) {
					destination.push(result);
				}
			};
			const names = projectNames.read(reader);
			const conversationDetails = (session: ISession, thread: IChat | undefined): Pick<SearchResult, 'category' | 'icon' | 'description' | 'updatedAt'> => {
				const project = names.bySession.get(session.sessionId) ?? (chat ? undefined : getSessionWorkspaceDisplayInfo(session.workspace.get())?.label);
				const parent = thread && thread.origin.get().type !== 'root' ? session.title.get() : undefined;
				return {
					category: chat ? 'chats' : 'sessions',
					icon: chat ? Lxicon.chatSession : Lxicon.code,
					description: [project, session.providerLabel.get(), parent].filter(Boolean).join(' · '),
					updatedAt: (thread?.updatedAt.get() ?? thread?.createdAt)?.getTime(),
				};
			};
			const listedChats = new Set<string>();
			if (chat && (category === 'all' || category === 'chats')) {
				for (const result of chatResults.read(reader)) {
					if (result.target.kind === 'contributed' && result.target.sessionId) listedChats.add(result.target.sessionId);
					addResult(result);
				}
			}
			for (const result of contributed) {
				if (result.category !== 'bots') addResult(result);
			}
			for (const { draft, title } of draftService.drafts.read(reader)) {
				if ((draft.mode ?? 'code') !== scope) continue;
				addResult({
					id: `draft:${draft.untitledSessionId}`, category: chat ? 'chats' : 'sessions',
					title,
					description: [draft.projectId && names.byId.get(draft.projectId), localize('sessions.history.draft', 'Draft')].filter(Boolean).join(' · '),
					icon: chat ? Lxicon.chat : Lxicon.code, target: { kind: 'draft', id: draft.untitledSessionId },
				});
			}
			for (const session of sessions.sessions) {
				if (category !== 'all' && category !== 'sessions' && category !== 'chats') continue;
				if (getSessionWindowMode(session) !== scope || listedChats.has(session.sessionId)) continue;
				const matchingPullRequests = number === undefined ? undefined : github.getSessionPullRequests(session.sessionId)
					.filter(request => request.number === number)
					.map(request => `${request.owner}/${request.repo} #${request.number}`).join(' · ');
				if (session.isArchived.get() === true) {
					const root = session.mainChat.get();
					addResult({
						id: root ? `session:${session.sessionId}:${root.threadId}` : `archived:${session.sessionId}`,
						...conversationDetails(session, root), title: session.title.get().trim() || localize('chat.sessions.new', 'New Session'),
						target: { kind: 'archivedSession', sessionId: session.sessionId },
					}, archived, matchingPullRequests);
					continue;
				}
				const activeThreads = session.chats.get().filter(thread => thread.isArchived.get() === false && !isInlineFollowUp(thread.origin.get()));
				// A PR links to the session. Open its primary conversation without repeating the match for every thread.
				const main = getMainChat(session, activeThreads);
				const primary = matchingPullRequests && (main ?? activeThreads[0]);
				for (const thread of activeThreads) {
					addResult({
						id: `session:${session.sessionId}:${thread.threadId}`, ...conversationDetails(session, thread),
						title: (thread === main ? session.title.get() : thread.title.get() || session.title.get()).trim() || localize('chat.sessions.new', 'New Session'),
						target: { kind: 'session', sessionId: session.sessionId, threadId: thread.threadId, ...(chat && { chat: true as const }) },
					}, results, thread === primary ? matchingPullRequests : undefined);
				}
			}
			// Message matches need not contain the query in their label. Prefer any exact local thread match.
			const matched = new Set([...results, ...archived].flatMap(({ target }) =>
				'sessionId' in target && target.sessionId ? [target.sessionId] : []));
			for (const session of remote.hits) {
				const id = session.sessionId;
				if (matched.has(id) || getSessionWindowMode(session) !== scope) continue;
				if (category !== 'all' && category !== 'sessions' && category !== 'chats') continue;
				const isArchived = session.isArchived.get() === true;
				const active = session.chats.get().filter(thread => thread.isArchived.get() === false && !isInlineFollowUp(thread.origin.get()));
				const thread = isArchived ? session.mainChat.get() : active.find(thread => thread.title.get() && pattern.matches(thread.title.get()!))
					?? getMainChat(session, active) ?? active[0];
				if (!thread && !isArchived) continue;
				matched.add(id);
				(isArchived ? archived : results).push({
					id: isArchived ? `archived:${id}` : `session:${id}:${thread!.threadId}`,
					...conversationDetails(session, thread),
					title: thread?.title.get()?.trim() || session.title.get().trim() || localize('chat.sessions.new', 'New Session'),
					target: isArchived ? { kind: 'archivedSession', sessionId: id }
						: { kind: 'session', sessionId: id, threadId: thread!.threadId, ...(chat && { chat: true as const }) },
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
				if (result.category === 'bots') addResult(chat && result.icon.id === Lxicon.codeReview.id ? { ...result, icon: Lxicon.bot } : result);
			}
			addResult({ id: 'action:newSession', category: 'actions', title: localize('chat.sessions.new', 'New Session'), icon: Lxicon.addLarge, target: { kind: 'newSession' } });
			return {
				query, category, scope,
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
