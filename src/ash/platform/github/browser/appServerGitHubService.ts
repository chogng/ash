import { CloudSandboxAuthenticationRequiredError, CloudSandboxRequestError, type ICloudSandboxBackend } from '../../agentHost/common/cloudSandboxAgentHost.js';
import { decodeBase64 } from '../../../base/common/buffer.js';
import { GitHubRepositoryEntryKind, type GitHubRepositoryTree, type GitHubRepositoryBlob } from '../common/githubService.js';
import type { GitHubCheckDetails, GitHubCheckTarget, GitHubPullRequestChecks } from '../common/githubService.js';
import type { GitHubRemoteRepository, GitHubRepositoryVisibility, GitHubRepositoryBranch, GitHubBranchProtection, GitHubShareLink } from '../common/githubService.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellationError, onUnexpectedError } from '../../../base/common/errors.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { Event } from '../../../base/common/event.js';
import type { GitHubIssueReference, GitHubPullRequestReference } from '../common/githubService.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import { AppServerRemoteError } from '../../agentHost/common/appServerError.js';
import { APP_SERVER_METHODS } from '../../../../../.build/protocol/typescript/index.js';
import type { AppServerMethod, MethodParams, MethodResult } from '../../../../../.build/protocol/typescript/index.js';
import { GitHubError, GitHubErrorCode, GitHubDiffSide, GitHubReviewerChange } from '../common/githubService.js';
import { GitHubManagedSettingsReadMode, type GitHubManagedSettingsSnapshot } from '../common/githubService.js';
import type { IGitHubService, GitHubAccount, GitHubNotificationFilter, GitHubNotification, GitHubCreateFork, GitHubFork, GitHubRequestedReviewers, GitHubCommit, GitHubRepository, GitHubRepositoryInfo, GitHubIssueState, GitHubIssuePage, GitHubIssueDetails, GitHubCreateIssue, GitHubUpdateIssue, GitHubIssue, GitHubComment, GitHubPage, GitHubPullRequest, GitHubCreatePullRequest, GitHubUpdatePullRequest, GitHubPullRequestFiles, GitHubPullRequestReview, GitHubReview, GitHubPullRequestTarget, GitHubMerge, GitHubMergeResult, GitHubChecks, GitHubLabel, GitHubFileContent, GitHubReviewDiff, GitHubReviewThreads, GitHubReviewComments, GitHubReviewComment, GitHubReviewThreadState } from '../common/githubService.js';

type GitHubMethod = Exclude<Extract<AppServerMethod, `github/${string}`>, 'github/cancel' | `github/session/${string}`>;
enum RequestKind { Read, Write }

export class AppServerGitHubService implements IGitHubService {
	declare readonly _serviceBrand: undefined;
	// Reference writes publish catalog-only invalidation. Thread progress also
	// changes the Session, but must not restart GitHub reads during every turn.
	public readonly onDidChangeSessionPullRequests: Event<string> = listener => this.connection.onNotification(notification => {
		if (notification.method === 'session/changed' && !notification.params.agentTreeChanged) { listener(notification.params.sessionId); }
	});
	public readonly onDidChangeSessionIssues: Event<string> = listener => this.connection.onNotification(notification => {
		if (notification.method === 'session/changed' && !notification.params.agentTreeChanged) { listener(notification.params.sessionId); }
	});
	constructor(private readonly connection: AppServerProtocolClient) { }

	public async listSessionPullRequests(sessionId: string): Promise<readonly GitHubPullRequestReference[]> {
		const result = await this.referenceRequest('github/session/pullRequests', { sessionId });
		return result.references.map(reference => ({
			repository: { ...reference.repository },
			number: reference.number,
			...(reference.isArtifact === true ? { isArtifact: true } : {}),
			...(reference.artifactId !== undefined ? { artifactId: reference.artifactId } : {}),
			...(reference.lastAction ? { lastAction: { ...reference.lastAction } } : {}),
			...(reference.artifactOrigin !== undefined ? { artifactOrigin: { ...reference.artifactOrigin } } : {}),
		}));
	}
	public async attachSessionPullRequest(sessionId: string, reference: GitHubPullRequestReference): Promise<void> {
		await this.referenceRequest('github/session/pullRequest/attach', { sessionId, reference });
	}
	public async detachSessionPullRequest(sessionId: string, reference: GitHubPullRequestReference): Promise<void> {
		await this.referenceRequest('github/session/pullRequest/detach', { sessionId, reference });
	}

	public async listSessionIssues(sessionId: string): Promise<readonly GitHubIssueReference[]> {
		const result = await this.referenceRequest('github/session/issues', { sessionId });
		return result.references.map(reference => ({ repository: { ...reference.repository }, number: reference.number }));
	}
	public async attachSessionIssue(sessionId: string, reference: GitHubIssueReference): Promise<void> {
		await this.referenceRequest('github/session/issue/attach', { sessionId, reference });
	}
	public async detachSessionIssue(sessionId: string, reference: GitHubIssueReference): Promise<void> {
		await this.referenceRequest('github/session/issue/detach', { sessionId, reference });
	}

	private async referenceRequest<M extends Extract<AppServerMethod, `github/session/${string}`>>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
		try {
			return await appServerRequest(this.connection, method, params);
		} catch (error) {
			if (error instanceof AppServerRemoteError) { throw githubError(error); }
			throw new GitHubError((method === 'github/session/pullRequests' || method === 'github/session/issues') ? GitHubErrorCode.Unavailable : GitHubErrorCode.SubmissionUncertain);
		}
	}

	public async searchRepositories(accountId: string, query: string, page: number, token?: CancellationToken): Promise<GitHubPage<GitHubRemoteRepository>> {
		const result = await this.request('github/repository/search', { accountId, query, page }, RequestKind.Read, token);
		return { items: result.repositories.map(row => ({ ...row, repository: { ...row.repository, accountId } })), nextPage: result.nextPage };
	}
	public async createRepository(accountId: string, name: string, description: string, visibility: GitHubRepositoryVisibility, token?: CancellationToken): Promise<GitHubRemoteRepository> {
		const result = await this.request('github/repository/create', { accountId, name, description, visibility }, RequestKind.Write, token);
		return { ...result, repository: { ...result.repository, accountId } };
	}
	public async listRepositoryBranches(repository: GitHubRepository, page: number, token?: CancellationToken): Promise<GitHubPage<GitHubRepositoryBranch>> {
		const result = await this.request('github/repository/branches', { repository, page }, RequestKind.Read, token);
		return { items: result.branches, nextPage: result.nextPage };
	}
	public async readBranchProtection(repository: GitHubRepository, token?: CancellationToken): Promise<GitHubBranchProtection> {
		return this.request('github/repository/branchProtection', { repository }, RequestKind.Read, token);
	}
	public async shareLink(link: GitHubShareLink, token?: CancellationToken): Promise<string> {
		return (await this.request('github/share/link', { ...link, pathKind: link.pathKind ?? 'file', path: link.path ?? null, lines: link.lines ?? null, notebookCell: link.notebookCell ?? null }, RequestKind.Read, token)).url;
	}
	public async listAccounts(token?: CancellationToken): Promise<readonly GitHubAccount[]> {
		return (await this.request('github/account/list', {}, RequestKind.Read, token)).accounts.map(account => ({ ...account, credentialRevision: BigInt(account.credentialRevision) }));
	}
	public async readManagedSettings(accountId: string, token?: CancellationToken, mode = GitHubManagedSettingsReadMode.Automatic): Promise<GitHubManagedSettingsSnapshot> {
		const { settings, refresh } = await this.request('github/account/managedSettings', { accountId, mode }, RequestKind.Read, token);
		if (settings !== null && (typeof settings !== 'object' || Array.isArray(settings))) {
			throw new GitHubError(GitHubErrorCode.Unavailable);
		}
		if (refresh.state === 'ready') {
			return { settings, refresh };
		}
		let failure: GitHubErrorCode | 'invalidResponse';
		switch (refresh.failure) {
			case 'authenticationRequired': failure = GitHubErrorCode.AuthenticationRequired; break;
			case 'permissionDenied': failure = GitHubErrorCode.PermissionDenied; break;
			case 'rateLimited': failure = GitHubErrorCode.RateLimited; break;
			case 'updateRequired': failure = GitHubErrorCode.ManagedSettingsUpdateRequired; break;
			case 'invalidResponse': failure = 'invalidResponse'; break;
			case 'unavailable': failure = GitHubErrorCode.Unavailable; break;
			case 'timedOut': failure = GitHubErrorCode.TimedOut; break;
		}
		return { settings, refresh: { ...refresh, failure } };
	}
	public async connectToken(host: string, accessToken: string, token?: CancellationToken): Promise<GitHubAccount> {
		const account = await this.request('github/account/connect', { host, token: accessToken }, RequestKind.Write, token);
		return { ...account, credentialRevision: BigInt(account.credentialRevision) };
	}
	public async listNotifications(accountId: string, filter: GitHubNotificationFilter, page: number, token?: CancellationToken): Promise<GitHubPage<GitHubNotification>> {
		const result = await this.request('github/notifications/list', { accountId, filter, page }, RequestKind.Read, token);
		return { items: result.notifications.map(row => ({ ...row, repository: { ...row.repository, accountId } })), nextPage: result.nextPage };
	}
	public async markNotificationRead(accountId: string, threadId: string, token?: CancellationToken): Promise<void> {
		await this.request('github/notifications/read', { accountId, threadId }, RequestKind.Write, token);
	}
	public async markNotificationsRead(accountId: string, token?: CancellationToken): Promise<void> {
		await this.request('github/notifications/readAll', { accountId }, RequestKind.Write, token);
	}
	public async createFork(repository: GitHubRepository, fork: GitHubCreateFork, token?: CancellationToken): Promise<GitHubFork> {
		return this.request('github/repository/fork', { repository, ...fork }, RequestKind.Write, token);
	}
	public async requestedReviewers(repository: GitHubRepository, number: number, token?: CancellationToken): Promise<GitHubRequestedReviewers> {
		return this.request('github/pullRequest/reviewers', { repository, number }, RequestKind.Read, token);
	}
	public async changeReviewers(repository: GitHubRepository, number: number, change: GitHubReviewerChange, users: readonly string[], teams: readonly string[], token?: CancellationToken): Promise<GitHubRequestedReviewers> {
		return this.request('github/pullRequest/reviewers/change', { repository, number, change, users: [...users], teams: [...teams] }, RequestKind.Write, token);
	}
	public async updateReviewComment(repository: GitHubRepository, number: number, commentId: string, body: string, token?: CancellationToken): Promise<GitHubReviewComment> {
		return this.request('github/pullRequest/comment/update', { repository, number, commentId, body }, RequestKind.Write, token);
	}
	public async deleteReviewComment(repository: GitHubRepository, number: number, commentId: string, token?: CancellationToken): Promise<void> {
		await this.request('github/pullRequest/comment/delete', { repository, number, commentId }, RequestKind.Write, token);
	}

	public async readCommit(repository: GitHubRepository, sha: string, token?: CancellationToken): Promise<GitHubCommit> {
		return { ...await this.request('github/commit/read', { repository, sha }, RequestKind.Read, token) };
	}

	public async readRepository(repository: GitHubRepository, token?: CancellationToken): Promise<GitHubRepositoryInfo> {
		return { ...await this.request('github/repository/read', { repository }, RequestKind.Read, token) };
	}
	public async listIssues(repository: GitHubRepository, state: GitHubIssueState, query: string, page: number, token?: CancellationToken): Promise<GitHubIssuePage> {
		const result = await this.request('github/issue/list', { repository, state, query, page }, RequestKind.Read, token);
		return { items: result.issues.map(issue => ({ ...issue })), nextPage: result.nextPage, notice: result.notice };
	}
	public async readIssue(repository: GitHubRepository, number: number, token?: CancellationToken): Promise<GitHubIssueDetails> {
		const result = await this.request('github/issue/read', { repository, number }, RequestKind.Read, token);
		return { ...result.issue, body: result.body, comments: result.comments.map(comment => ({ ...comment })) };
	}
	public async createIssue(repository: GitHubRepository, issue: GitHubCreateIssue, token?: CancellationToken): Promise<GitHubIssue> {
		const result = await this.request('github/issue/create', { repository, title: issue.title, body: issue.body, labels: [...issue.labels], assignees: [...issue.assignees] }, RequestKind.Write, token);
		return { ...result.issue, body: result.body };
	}
	public async updateIssue(repository: GitHubRepository, number: number, update: GitHubUpdateIssue, token?: CancellationToken): Promise<GitHubIssue> {
		const result = await this.request('github/issue/update', { repository, number, title: update.title ?? null, body: update.body ?? null, state: update.state ?? null, labels: update.labels ? [...update.labels] : null, assignees: update.assignees ? [...update.assignees] : null }, RequestKind.Write, token);
		return { ...result.issue, body: result.body };
	}
	public async listComments(repository: GitHubRepository, number: number, page: number, token?: CancellationToken): Promise<GitHubPage<GitHubComment>> {
		const result = await this.request('github/comment/list', { repository, number, page }, RequestKind.Read, token);
		return { items: result.comments.map(comment => ({ ...comment })), nextPage: result.nextPage };
	}
	public async createComment(repository: GitHubRepository, number: number, body: string, token?: CancellationToken): Promise<GitHubComment> {
		return { ...await this.request('github/comment/create', { repository, number, body }, RequestKind.Write, token) };
	}
	public async updateComment(repository: GitHubRepository, commentId: number, body: string, token?: CancellationToken): Promise<GitHubComment> {
		return { ...await this.request('github/comment/update', { repository, commentId, body }, RequestKind.Write, token) };
	}
	public async deleteComment(repository: GitHubRepository, commentId: number, token?: CancellationToken): Promise<void> {
		await this.request('github/comment/delete', { repository, commentId }, RequestKind.Write, token);
	}
	public async listPullRequests(repository: GitHubRepository, state: GitHubIssueState, page: number, token?: CancellationToken, options?: { readonly head: string; }): Promise<GitHubPage<GitHubPullRequest>> {
		const result = await this.request('github/pullRequest/list', { repository, state, page, ...options }, RequestKind.Read, token);
		return { items: result.pullRequests.map(pullRequest => ({ ...pullRequest })), nextPage: result.nextPage };
	}
	public async readPullRequest(repository: GitHubRepository, number: number, token?: CancellationToken): Promise<GitHubPullRequest> {
		return { ...await this.request('github/pullRequest/read', { repository, number }, RequestKind.Read, token) };
	}
	public async createPullRequest(repository: GitHubRepository, request: GitHubCreatePullRequest, token?: CancellationToken): Promise<GitHubPullRequest> {
		return { ...await this.request('github/pullRequest/create', { repository, ...request }, RequestKind.Write, token) };
	}
	public async updatePullRequest(repository: GitHubRepository, number: number, update: GitHubUpdatePullRequest, token?: CancellationToken): Promise<GitHubPullRequest> {
		return { ...await this.request('github/pullRequest/update', { repository, number, title: update.title ?? null, body: update.body ?? null, state: update.state ?? null, base: update.base ?? null }, RequestKind.Write, token) };
	}
	public async listPullRequestFiles(repository: GitHubRepository, number: number, page: number, token?: CancellationToken): Promise<GitHubPullRequestFiles> {
		const result = await this.request('github/pullRequest/files', { repository, number, page }, RequestKind.Read, token);
		return { items: result.files.map(file => ({ ...file })), nextPage: result.nextPage, limitReached: result.limitReached };
	}
	public async listPullRequestReviews(repository: GitHubRepository, number: number, page: number, token?: CancellationToken): Promise<GitHubPage<GitHubPullRequestReview>> {
		const result = await this.request('github/pullRequest/reviews', { repository, number, page }, RequestKind.Read, token);
		return { items: result.reviews.map(review => ({ ...review })), nextPage: result.nextPage };
	}
	public async readReviewDiff(repository: GitHubRepository, number: number, commit: string, page: number, token?: CancellationToken): Promise<GitHubReviewDiff> {
		const result = await this.request('github/pullRequest/diff', { repository, number, commit, page }, RequestKind.Read, token);
		return { baseCommit: result.baseCommit, files: { items: result.files.files.map(file => ({ ...file })), nextPage: result.files.nextPage, limitReached: result.files.limitReached } };
	}
	public async readRepositoryTree(repository: GitHubRepository, reference: string, token?: CancellationToken): Promise<GitHubRepositoryTree> {
		const tree = await this.request('github/repository/tree', { repository, reference }, RequestKind.Read, token);
		return {
			sha: tree.sha, entries: tree.entries.map(entry => ({
				...entry, kind: {
					file: GitHubRepositoryEntryKind.File, directory: GitHubRepositoryEntryKind.Directory,
					symbolicLink: GitHubRepositoryEntryKind.SymbolicLink, submodule: GitHubRepositoryEntryKind.Submodule,
				}[entry.kind]
			}))
		};
	}
	public async readRepositoryBlob(repository: GitHubRepository, sha: string, token?: CancellationToken): Promise<GitHubRepositoryBlob> {
		const blob = await this.request('github/repository/blob', { repository, sha }, RequestKind.Read, token);
		return { sha: blob.sha, bytes: decodeBase64(blob.contentBase64).buffer };
	}
	public async readFile(repository: GitHubRepository, commit: string, path: string, token?: CancellationToken): Promise<GitHubFileContent> {
		return { ...await this.request('github/file/read', { repository, commit, path }, RequestKind.Read, token) };
	}
	public async listReviewThreads(repository: GitHubRepository, number: number, cursor: string | null, token?: CancellationToken): Promise<GitHubReviewThreads> {
		const result = await this.request('github/pullRequest/threads', { repository, number, cursor }, RequestKind.Read, token);
		return { nextCursor: result.nextCursor, threads: result.threads.map(thread => ({ ...thread, side: thread.side === 'LEFT' ? GitHubDiffSide.Left : GitHubDiffSide.Right })) };
	}
	public async readReviewThreadComments(repository: GitHubRepository, number: number, threadId: string, cursor: string | null, token?: CancellationToken): Promise<GitHubReviewComments> {
		const result = await this.request('github/pullRequest/thread/read', { repository, number, threadId, cursor }, RequestKind.Read, token);
		return { comments: result.comments.map(comment => ({ ...comment })), nextCursor: result.nextCursor };
	}
	public async replyReviewThread(repository: GitHubRepository, number: number, threadId: string, body: string, token?: CancellationToken): Promise<GitHubReviewComment> {
		return { ...await this.request('github/pullRequest/thread/reply', { repository, number, threadId, body }, RequestKind.Write, token) };
	}
	public async resolveReviewThread(repository: GitHubRepository, number: number, threadId: string, state: GitHubReviewThreadState, token?: CancellationToken): Promise<void> {
		await this.request('github/pullRequest/thread/resolve', { repository, number, threadId, state }, RequestKind.Write, token);
	}
	public async reviewPullRequest(repository: GitHubRepository, number: number, review: GitHubReview, token?: CancellationToken): Promise<GitHubPullRequestReview> {
		return { ...await this.request('github/pullRequest/review', { repository, number, ...review, comments: [...(review.comments ?? [])] }, RequestKind.Write, token) };
	}
	public async mergePullRequest(repository: GitHubRepository, number: number, merge: GitHubMerge, token?: CancellationToken): Promise<GitHubMergeResult> {
		return { ...await this.request('github/pullRequest/merge', { ...merge, repository, number }, RequestKind.Write, token) };
	}
	public async markPullRequestReadyForReview(repository: GitHubRepository, number: number, target: GitHubPullRequestTarget, token?: CancellationToken): Promise<void> {
		await this.request('github/pullRequest/markReady', { ...target, repository, number }, RequestKind.Write, token);
	}
	public async disableAutoMerge(repository: GitHubRepository, number: number, target: GitHubPullRequestTarget, token?: CancellationToken): Promise<void> {
		await this.request('github/pullRequest/disableAutoMerge', { ...target, repository, number }, RequestKind.Write, token);
	}
	public async enableAutoMerge(repository: GitHubRepository, number: number, merge: GitHubMerge, token?: CancellationToken): Promise<void> {
		await this.request('github/pullRequest/autoMerge', { ...merge, repository, number }, RequestKind.Write, token);
	}
	public async readCheckDetails(repository: GitHubRepository, target: GitHubCheckTarget, page: number, token?: CancellationToken): Promise<GitHubCheckDetails> {
		const details = await this.request('github/check/details', { repository, ...target, page }, RequestKind.Read, token);
		return { ...details, annotations: details.annotations.map(annotation => ({ ...annotation })) };
	}
	public async readCheckLog(repository: GitHubRepository, target: GitHubCheckTarget, token?: CancellationToken): Promise<string> {
		return (await this.request('github/check/log', { repository, ...target }, RequestKind.Read, token)).url;
	}
	public async rerunCheck(repository: GitHubRepository, target: GitHubCheckTarget, token?: CancellationToken): Promise<void> {
		await this.request('github/check/rerun', { repository, ...target }, RequestKind.Write, token);
	}
	public async readChecks(repository: GitHubRepository, commit: string, page: number, token?: CancellationToken): Promise<GitHubChecks> {
		const result = await this.request('github/checks', { repository, commit, page }, RequestKind.Read, token);
		return { state: result.state, statuses: result.statuses.map(status => ({ ...status })), checks: result.checks.map(check => ({ ...check })), nextPage: result.nextPage };
	}
	public async readPullRequestChecks(repository: GitHubRepository, number: number, headCommit: string, token?: CancellationToken): Promise<GitHubPullRequestChecks> {
		return this.request('github/pullRequest/checks', { repository, number, headCommit }, RequestKind.Read, token);
	}
	public async listLabels(repository: GitHubRepository, token?: CancellationToken): Promise<readonly GitHubLabel[]> {
		const result = await this.request('github/labels/list', { repository }, RequestKind.Read, token);
		return result.labels.map(label => ({ ...label }));
	}
	public async createLabel(repository: GitHubRepository, label: GitHubLabel, token?: CancellationToken): Promise<GitHubLabel> {
		return { ...await this.request('github/label/create', { repository, ...label }, RequestKind.Write, token) };
	}
	public async updateLabelColor(repository: GitHubRepository, label: GitHubLabel, token?: CancellationToken): Promise<GitHubLabel> {
		return { ...await this.request('github/label/update', { repository, ...label }, RequestKind.Write, token) };
	}
	public async listAssignees(repository: GitHubRepository, token?: CancellationToken): Promise<readonly string[]> {
		const result = await this.request('github/assignees/list', { repository }, RequestKind.Read, token);
		return [...result.assignees];
	}

	public createCloudSandbox(accountId: string): ICloudSandboxBackend {
		const execute = async (environmentId: string, action: MethodParams<'github/sandbox'>['action'], token?: CancellationToken) => {
			const kind = action.kind === 'environment' || action.kind === 'list' ? RequestKind.Read : RequestKind.Write;
			try {
				return await this.request('github/sandbox', { accountId, environmentId, action }, kind, token);
			} catch (error) {
				if (!(error instanceof GitHubError)) throw error;
				switch (error.code) {
					case GitHubErrorCode.AuthenticationRequired: throw new CloudSandboxAuthenticationRequiredError();
					case GitHubErrorCode.NotFound: throw new CloudSandboxRequestError(404, 'Sandbox not found');
					case GitHubErrorCode.PermissionDenied: throw new CloudSandboxRequestError(403, 'Sandbox access denied');
					case GitHubErrorCode.SubmissionUncertain: throw new CloudSandboxRequestError(undefined, 'Operation not confirmed', undefined, undefined, 'indeterminate');
					default: throw error;
				}
			}
		};
		const unexpected = () => new CloudSandboxRequestError(undefined, 'Unexpected sandbox response');
		return {
			api: {
				_serviceBrand: undefined,
				async getEnvironment(id, token) {
					const result = await execute(id, { kind: 'environment' }, token);
					if (result.kind !== 'environment') throw unexpected();
					return { id, capabilities: { features: result.features } };
				},
				async listPorts(id, token) {
					const result = await execute(id, { kind: 'list' }, token);
					if (result.kind !== 'ports') throw unexpected();
					return result.ports;
				},
				async forwardPort(id, port, token) {
					const result = await execute(id, { kind: 'forward', port }, token);
					if (result.kind !== 'forwarded' || result.item.port !== port) throw unexpected();
					return result.item;
				},
				async stopForwardingPort(id, port, token) {
					const result = await execute(id, { kind: 'stop', port }, token);
					if (result.kind !== 'done') throw unexpected();
				},
			},
			relay: {
				_serviceBrand: undefined,
				async open({ environmentId, port, machine }, token) {
					const result = await execute(environmentId, { kind: 'open', port, machine }, token);
					switch (result.kind) {
						case 'opened': return result;
						case 'notForwarded': return { kind: 'failed', reason: 'notFound' };
						case 'notListening': case 'unauthorized': case 'unsupported': return { kind: 'failed', reason: result.kind };
						default: throw unexpected();
					}
				},
				async close(environmentId, id) {
					const result = await execute(environmentId, { kind: 'close', id });
					if (result.kind !== 'done') throw unexpected();
				},
			},
		};
	}

	private async request<M extends GitHubMethod>(method: M, params: Omit<MethodParams<M>, 'operationId'>, kind: RequestKind, token: CancellationToken = CancellationToken.None): Promise<MethodResult<M>> {
		if (token.isCancellationRequested) { throw new CancellationError(); }
		if (this.connection.state !== 'ready' || this.connection.capabilities?.github !== true || this.connection.capabilities.contracts.github?.version !== 2) { throw new GitHubError(GitHubErrorCode.Unavailable); }
		const operationId = generateUuid();
		const bound = 'repository' in params ? params.repository as GitHubRepository : undefined;
		const wire = bound ? { ...params, ...(method === 'github/share/link' ? {} : { accountId: bound.accountId }), repository: { host: bound.host, owner: bound.owner, name: bound.name } } : params;
		const controller = kind === RequestKind.Read ? new AbortController() : undefined;
		const response = this.connection.request(APP_SERVER_METHODS[method], { ...wire, operationId } as MethodParams<M>, controller ? { signal: controller.signal } : undefined);
		let cancellationSent = false;
		const cancel = () => {
			if (cancellationSent) return;
			cancellationSent = true;
			// Reads retire their payload, while settlement still follows the original
			// response so refresh owners can coalesce until remote work finishes.
			// Writes retain that response as the authority for a committed outcome.
			controller?.abort();
			void appServerRequest(this.connection, 'github/cancel', { operationId }).then(() => { }, onUnexpectedError);
		};
		const listener = token.onCancellationRequested(cancel);
		if (token.isCancellationRequested) cancel();
		try {
			const result = await response;
			if (kind === RequestKind.Read && token.isCancellationRequested) { throw new CancellationError(); }
			return result;
		} catch (error) {
			if (error instanceof CancellationError) { throw error; }
			if (error instanceof AppServerRemoteError) { throw githubError(error); }
			throw new GitHubError(kind === RequestKind.Write ? GitHubErrorCode.SubmissionUncertain : GitHubErrorCode.Unavailable);
		} finally { listener.dispose(); }
	}
}

export function createDisconnectedGitHubService(): IGitHubService {
	const unavailable = async (): Promise<never> => { throw new GitHubError(GitHubErrorCode.Unavailable); };
	return {
		_serviceBrand: undefined,
		onDidChangeSessionIssues: Event.None, listSessionIssues: unavailable, attachSessionIssue: unavailable, detachSessionIssue: unavailable,
		onDidChangeSessionPullRequests: Event.None, listSessionPullRequests: unavailable, attachSessionPullRequest: unavailable, detachSessionPullRequest: unavailable,
		listAccounts: unavailable, listNotifications: unavailable, markNotificationRead: unavailable, markNotificationsRead: unavailable, createFork: unavailable, connectToken: unavailable, requestedReviewers: unavailable, changeReviewers: unavailable, updateReviewComment: unavailable, deleteReviewComment: unavailable,
		readManagedSettings: unavailable, readCommit: unavailable,
		searchRepositories: unavailable, createRepository: unavailable, listRepositoryBranches: unavailable, readBranchProtection: unavailable, shareLink: unavailable, readRepository: unavailable, listIssues: unavailable, readIssue: unavailable, createIssue: unavailable, updateIssue: unavailable,
		listComments: unavailable, createComment: unavailable, updateComment: unavailable, deleteComment: unavailable,
		listPullRequests: unavailable, readPullRequest: unavailable, createPullRequest: unavailable, updatePullRequest: unavailable,
		listPullRequestFiles: unavailable, listPullRequestReviews: unavailable, reviewPullRequest: unavailable, mergePullRequest: unavailable, enableAutoMerge: unavailable, markPullRequestReadyForReview: unavailable, disableAutoMerge: unavailable,
		readReviewDiff: unavailable, readRepositoryTree: unavailable, readRepositoryBlob: unavailable, readFile: unavailable, listReviewThreads: unavailable, readReviewThreadComments: unavailable, replyReviewThread: unavailable, resolveReviewThread: unavailable,
		readCheckDetails: unavailable, readCheckLog: unavailable, rerunCheck: unavailable, readChecks: unavailable, readPullRequestChecks: unavailable, listLabels: unavailable, createLabel: unavailable, updateLabelColor: unavailable, listAssignees: unavailable,
	};
}

function githubError(error: AppServerRemoteError): Error {
	switch (error.errorName) {
		case 'RequestCancelled': return new CancellationError();
		case 'InvalidParams': return new GitHubError(GitHubErrorCode.InvalidInput);
		case 'AccountAuthenticationRequired': return new GitHubError(GitHubErrorCode.AuthenticationRequired);
		case 'GitHubPermissionDenied': return new GitHubError(GitHubErrorCode.PermissionDenied);
		case 'GitHubRateLimited': return new GitHubError(GitHubErrorCode.RateLimited);
		case 'GitHubManagedSettingsUpdateRequired': return new GitHubError(GitHubErrorCode.ManagedSettingsUpdateRequired);
		case 'GitHubNotFound': return new GitHubError(GitHubErrorCode.NotFound);
		case 'GitHubConflict': return new GitHubError(GitHubErrorCode.Conflict);
		case 'GitHubTimedOut': return new GitHubError(GitHubErrorCode.TimedOut);
		case 'GitHubSubmissionUncertain': return new GitHubError(GitHubErrorCode.SubmissionUncertain);
		case 'AccountUnavailable': case 'GitHubUnavailable': return new GitHubError(GitHubErrorCode.Unavailable);
		default: return new GitHubError(GitHubErrorCode.OperationFailed);
	}
}
