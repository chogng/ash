import type { AccountStatus } from '../../accounts/common/accountService.js';
import type { JsonValue } from '../../../base/common/jsonValue.js';
import type { CancellationToken } from '../../../base/common/cancellation.js';
import type { Event } from '../../../base/common/event.js';
import type { ArtifactOrigin } from '../../artifactIntegrations/common/artifactIntegration.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export enum GitHubIssueState { Open = 'open', Closed = 'closed' }
export enum GitHubMergeMethod { Merge = 'merge', Squash = 'squash', Rebase = 'rebase' }
export enum GitHubReviewEvent { Approve = 'approve', RequestChanges = 'requestChanges', Comment = 'comment' }
export enum GitHubErrorCode {
	InvalidInput = 'invalidInput',
	AuthenticationRequired = 'authenticationRequired',
	PermissionDenied = 'permissionDenied',
	RateLimited = 'rateLimited',
	ManagedSettingsUpdateRequired = 'managedSettingsUpdateRequired',
	NotFound = 'notFound',
	Conflict = 'conflict',
	Unavailable = 'unavailable',
	TimedOut = 'timedOut',
	SubmissionUncertain = 'submissionUncertain',
	OperationFailed = 'operationFailed',
}

export class GitHubError extends Error {
	constructor(public readonly code: GitHubErrorCode) {
		super(code);
		this.name = 'GitHubError';
	}
}

export interface GitHubAccount { readonly id: string; readonly host: string; readonly login: string; readonly status: AccountStatus; readonly credentialRevision: bigint; readonly oauthScopes?: readonly string[]; }

/** Only known OAuth App grants can be extended by browser sign-in. */
export function needsGitHubAccess(account: GitHubAccount, access: 'repository' | 'notifications'): boolean {
	const scopes = account.oauthScopes;
	// GitHub accepts repo for the notification endpoints as well.
	return scopes !== undefined && !scopes.includes('repo') && (access === 'repository' || !scopes.includes('notifications'));
}

export enum GitHubManagedSettingsReadMode { Automatic = 'automatic', Retry = 'retry' }

/** Provider-owned refresh history and last successful settings for the selected grant. */
export interface GitHubManagedSettingsSnapshot {
	readonly settings: Readonly<Record<string, JsonValue>> | null;
	readonly refresh:
	| { readonly state: 'ready'; readonly lastAttemptAt: number; readonly lastSuccessAt: number; }
	| { readonly state: 'failed'; readonly lastAttemptAt: number; readonly lastSuccessAt: number | null; readonly failure: GitHubErrorCode | 'invalidResponse'; };
}

/** Durable association without account credentials or cached remote status. */
export interface GitHubPullRequestReference {
	/** True when the session produced the PR. Older associations are references. */
	readonly isArtifact?: boolean;
	readonly artifactId?: string;
	readonly lastAction?: { readonly action: string; readonly method: string; readonly head: string; readonly state: string; };
	readonly artifactOrigin?: ArtifactOrigin & { readonly turnId: string; };
	readonly repository: { readonly host: string; readonly owner: string; readonly name: string; };
	readonly number: number;
}
/** Durable association without account credentials or cached remote status. */
export interface GitHubIssueReference {
	readonly repository: { readonly host: string; readonly owner: string; readonly name: string; };
	readonly number: number;
}
export enum GitHubNotificationFilter { Unread = 'unread', All = 'all', Participating = 'participating' }
export enum GitHubForkBranches { All = 'all', Default = 'default' }
export interface GitHubNotification { readonly id: string; readonly title: string; readonly subjectType: string; readonly reason: string; readonly unread: boolean; readonly updatedAt: string; readonly repository: GitHubRepository; readonly url: string; }
export interface GitHubCreateFork { readonly organization: string | null; readonly name: string; readonly branches: GitHubForkBranches; }
/** Creation has been accepted; GitHub may still be copying Git objects. */
export interface GitHubFork { readonly fullName: string; readonly url: string; readonly defaultBranch: string; }
export enum GitHubReviewerChange { Request = 'request', Remove = 'remove' }
export interface GitHubRequestedReviewers { readonly users: readonly string[]; readonly teams: readonly string[]; }
/** Account selection is captured with a repository operation; omitted selection uses the login default. */
export interface GitHubRepository { readonly accountId?: string; readonly host: string; readonly owner: string; readonly name: string; }
export interface GitHubPage<T> { readonly items: readonly T[]; readonly nextPage: number | null; }
export interface GitHubRemoteRepository {
	readonly repository: GitHubRepository;
	readonly description: string | null;
	readonly stars: number;
	readonly private: boolean;
	readonly defaultBranch: string;
	readonly htmlUrl: string;
	readonly cloneUrl: string;
	readonly sshUrl: string;
}
export type GitHubRepositoryVisibility = 'private' | 'public';
export interface GitHubRepositoryBranch { readonly name: string; readonly default: boolean; }
export interface GitHubBranchProtectionRule { readonly include: readonly string[]; readonly exclude: readonly string[]; }
export interface GitHubBranchProtection { readonly defaultBranch: string | null; readonly rules: readonly GitHubBranchProtectionRule[]; }
export interface GitHubShareLink {
	readonly pathKind?: 'file' | 'directory';
	readonly repository: GitHubRepository;
	readonly reference: string;
	readonly referenceKind: 'commit' | 'branch';
	readonly target: 'gitHub' | 'vscodeDev';
	readonly path?: string;
	readonly lines?: { readonly start: number; readonly end: number; };
	readonly notebookCell?: number;
}
export interface GitHubRepositoryInfo {
	readonly defaultBranch: string;
	readonly fullName: string;
	readonly allowMergeCommit: boolean;
	readonly allowSquashMerge: boolean;
	readonly allowRebaseMerge: boolean;
	readonly allowAutoMerge: boolean;
}
export interface GitHubIssueSummary {
	readonly number: number;
	readonly title: string;
	readonly url: string;
	readonly updatedAt: string;
	readonly state: string;
	readonly stateReason?: string;
	readonly labels: readonly string[];
	readonly assignees: readonly string[];
}
export interface GitHubIssue extends GitHubIssueSummary { readonly body: string; }
export interface GitHubIssueDetails extends GitHubIssue { readonly comments: readonly GitHubComment[]; }
export interface GitHubIssuePage extends GitHubPage<GitHubIssueSummary> { readonly notice: string; }
export interface GitHubComment { readonly id: number; readonly body: string; readonly url: string; readonly updatedAt: string; }
export interface GitHubCreateIssue { readonly title: string; readonly body: string; readonly labels: readonly string[]; readonly assignees: readonly string[]; }
export interface GitHubUpdateIssue { readonly title?: string; readonly body?: string; readonly state?: GitHubIssueState; readonly labels?: readonly string[]; readonly assignees?: readonly string[]; }
export interface GitHubPullRequest {
	readonly number: number;
	readonly title: string;
	readonly body: string;
	readonly url: string;
	readonly state: string;
	readonly draft: boolean;
	readonly mergedAt: string | null;
	/** Null means GitHub has not finished computing mergeability. */
	readonly mergeable: boolean | null;
	readonly headCommit: string;
	readonly headBranch: string;
	readonly headRepository: string | null;
	readonly baseBranch: string;
	readonly autoMerge: boolean;
}
export interface GitHubCreatePullRequest { readonly title: string; readonly body: string; readonly head: string; readonly base: string; readonly draft: boolean; }
export interface GitHubUpdatePullRequest { readonly title?: string; readonly body?: string; readonly state?: GitHubIssueState; readonly base?: string; }
export interface GitHubPullRequestFile {
	readonly filename: string;
	readonly status: string;
	readonly additions: number;
	readonly deletions: number;
	readonly changes: number;
	readonly patch: string | null;
	readonly previousFilename: string | null;
}
export interface GitHubPullRequestFiles extends GitHubPage<GitHubPullRequestFile> { readonly limitReached: boolean; }
export interface GitHubPullRequestReview { readonly id: number; readonly body: string; readonly state: string; readonly url: string; readonly commit: string; readonly submittedAt: string | null; }
export enum GitHubDiffSide { Left = 'LEFT', Right = 'RIGHT' }
export enum GitHubReviewThreadState { Resolved = 'resolved', Unresolved = 'unresolved' }
export interface GitHubReviewCommentInput { readonly path: string; readonly line: number; readonly side: GitHubDiffSide; readonly body: string; }
export interface GitHubReview { readonly commit: string; readonly event: GitHubReviewEvent; readonly body: string; readonly comments?: readonly GitHubReviewCommentInput[]; }
export enum GitHubRepositoryEntryKind { File = 'file', Directory = 'directory', SymbolicLink = 'symbolicLink', Submodule = 'submodule' }
export interface GitHubRepositoryTreeEntry { readonly path: string; readonly kind: GitHubRepositoryEntryKind; readonly sha: string; readonly size: number; }
export interface GitHubRepositoryTree { readonly sha: string; readonly entries: readonly GitHubRepositoryTreeEntry[]; }
export interface GitHubRepositoryBlob { readonly sha: string; readonly bytes: Uint8Array; }
export type GitHubFileContent = { readonly kind: 'text'; readonly text: string; } | { readonly kind: 'binary' | 'tooLarge'; };
export interface GitHubReviewComment {
	readonly id: string;
	readonly body: string;
	readonly url: string;
	readonly author: string | null;
	readonly createdAt?: string;
	readonly updatedAt?: string;
	readonly canUpdate: boolean;
	readonly canDelete: boolean;
}
export interface GitHubReviewComments { readonly comments: readonly GitHubReviewComment[]; readonly nextCursor: string | null; }
export interface GitHubReviewThread {
	readonly id: string;
	readonly path: string;
	readonly line: number | null;
	readonly side: GitHubDiffSide;
	readonly resolved: boolean;
	readonly outdated: boolean;
	readonly canResolve: boolean;
	readonly comments: GitHubReviewComments;
}
export interface GitHubReviewThreads { readonly threads: readonly GitHubReviewThread[]; readonly nextCursor: string | null; }
export interface GitHubReviewDiff { readonly baseCommit: string; readonly files: GitHubPullRequestFiles; }
/** The commit identifies the head the caller actually reviewed; GitHub enforces it during submission. */
export interface GitHubPullRequestTarget {
	readonly commit: string;
	readonly baseBranch: string;
	readonly artifact?: { readonly sessionId: string; readonly artifactId: string; };
}
export interface GitHubMerge {
	readonly commit: string;
	readonly method: GitHubMergeMethod;
	readonly artifact?: { readonly sessionId: string; readonly artifactId: string; };
}
export interface GitHubMergeResult { readonly commit: string; readonly merged: boolean; readonly message: string; }
export interface GitHubCommitStatus { readonly context: string; readonly state: string; readonly description: string | null; readonly targetUrl: string | null; }
export interface GitHubCommit {
	readonly sha: string;
	readonly url: string;
	readonly message: string;
	readonly author: string;
	readonly committedAt: string;
	readonly additions: number;
	readonly deletions: number;
}
export interface GitHubCheckRun { readonly id: number; readonly name: string; readonly status: string; readonly conclusion: string | null; readonly detailsUrl: string | null; }
export interface GitHubCheckAnnotation { readonly path: string; readonly startLine: number; readonly endLine: number; readonly annotationLevel: string; readonly message: string; readonly title: string | null; }
export interface GitHubCheckDetails { readonly title: string; readonly summary: string; readonly text: string; readonly annotations: readonly GitHubCheckAnnotation[]; readonly nextPage: number | null; readonly actionsJob: boolean; }
/** Captures both the PR head and its check; operations reject a moved PR. */
export interface GitHubCheckTarget { readonly number: number; readonly commit: string; readonly checkId: number; }
export interface GitHubChecks { readonly state: string; readonly statuses: readonly GitHubCommitStatus[]; readonly checks: readonly GitHubCheckRun[]; readonly nextPage: number | null; }
export type GitHubPullRequestChecksStatus = 'pending' | 'success' | 'failure' | 'neutral';
export interface GitHubPullRequestChecks {
	readonly status: GitHubPullRequestChecksStatus;
	readonly unreportedRequiredChecks?: readonly string[];
	readonly latestCheckAtUnixMs?: number;
}
export interface GitHubLabel { readonly name: string; readonly color: string; }

/** GitHub business operations use the account grant owned by the backend login service. */
export interface IGitHubService {
	readonly _serviceBrand: undefined;
	/** Binds sandbox operations to the selected account without exporting its credential. */
	createCloudSandbox?(accountId: string): import('../../agentHost/common/cloudSandboxAgentHost.js').ICloudSandboxBackend;
	readonly onDidChangeSessionPullRequests: Event<string>;
	listSessionPullRequests(sessionId: string): Promise<readonly GitHubPullRequestReference[]>;
	attachSessionPullRequest(sessionId: string, reference: GitHubPullRequestReference): Promise<void>;
	detachSessionPullRequest(sessionId: string, reference: GitHubPullRequestReference): Promise<void>;
	readonly onDidChangeSessionIssues: Event<string>;
	listSessionIssues(sessionId: string): Promise<readonly GitHubIssueReference[]>;
	attachSessionIssue(sessionId: string, reference: GitHubIssueReference): Promise<void>;
	detachSessionIssue(sessionId: string, reference: GitHubIssueReference): Promise<void>;
	/** Primary grant first; explicit selection does not change other consumers' primary grant. */
	listAccounts(token?: CancellationToken): Promise<readonly GitHubAccount[]>;
	readManagedSettings(accountId: string, token?: CancellationToken, mode?: GitHubManagedSettingsReadMode): Promise<GitHubManagedSettingsSnapshot>;
	connectToken(host: string, accessToken: string, token?: CancellationToken): Promise<GitHubAccount>;
	listNotifications(accountId: string, filter: GitHubNotificationFilter, page: number, token?: CancellationToken): Promise<GitHubPage<GitHubNotification>>;
	markNotificationRead(accountId: string, threadId: string, token?: CancellationToken): Promise<void>;
	markNotificationsRead(accountId: string, token?: CancellationToken): Promise<void>;
	createFork(repository: GitHubRepository, fork: GitHubCreateFork, token?: CancellationToken): Promise<GitHubFork>;
	requestedReviewers(repository: GitHubRepository, number: number, token?: CancellationToken): Promise<GitHubRequestedReviewers>;
	changeReviewers(repository: GitHubRepository, number: number, change: GitHubReviewerChange, users: readonly string[], teams: readonly string[], token?: CancellationToken): Promise<GitHubRequestedReviewers>;
	updateReviewComment(repository: GitHubRepository, number: number, commentId: string, body: string, token?: CancellationToken): Promise<GitHubReviewComment>;
	deleteReviewComment(repository: GitHubRepository, number: number, commentId: string, token?: CancellationToken): Promise<void>;
	readCommit(repository: GitHubRepository, sha: string, token?: CancellationToken): Promise<GitHubCommit>;
	searchRepositories(accountId: string, query: string, page: number, token?: CancellationToken): Promise<GitHubPage<GitHubRemoteRepository>>;
	createRepository(accountId: string, name: string, description: string, visibility: GitHubRepositoryVisibility, token?: CancellationToken): Promise<GitHubRemoteRepository>;
	listRepositoryBranches(repository: GitHubRepository, page: number, token?: CancellationToken): Promise<GitHubPage<GitHubRepositoryBranch>>;
	readBranchProtection(repository: GitHubRepository, token?: CancellationToken): Promise<GitHubBranchProtection>;
	shareLink(link: GitHubShareLink, token?: CancellationToken): Promise<string>;
	readRepository(repository: GitHubRepository, token?: CancellationToken): Promise<GitHubRepositoryInfo>;
	listIssues(repository: GitHubRepository, state: GitHubIssueState, query: string, page: number, token?: CancellationToken): Promise<GitHubIssuePage>;
	readIssue(repository: GitHubRepository, number: number, token?: CancellationToken): Promise<GitHubIssueDetails>;
	createIssue(repository: GitHubRepository, issue: GitHubCreateIssue, token?: CancellationToken): Promise<GitHubIssue>;
	updateIssue(repository: GitHubRepository, number: number, update: GitHubUpdateIssue, token?: CancellationToken): Promise<GitHubIssue>;
	listComments(repository: GitHubRepository, number: number, page: number, token?: CancellationToken): Promise<GitHubPage<GitHubComment>>;
	createComment(repository: GitHubRepository, number: number, body: string, token?: CancellationToken): Promise<GitHubComment>;
	updateComment(repository: GitHubRepository, commentId: number, body: string, token?: CancellationToken): Promise<GitHubComment>;
	deleteComment(repository: GitHubRepository, commentId: number, token?: CancellationToken): Promise<void>;
	listPullRequests(repository: GitHubRepository, state: GitHubIssueState, page: number, token?: CancellationToken, options?: { readonly head: string; }): Promise<GitHubPage<GitHubPullRequest>>;
	readPullRequest(repository: GitHubRepository, number: number, token?: CancellationToken): Promise<GitHubPullRequest>;
	createPullRequest(repository: GitHubRepository, request: GitHubCreatePullRequest, token?: CancellationToken): Promise<GitHubPullRequest>;
	updatePullRequest(repository: GitHubRepository, number: number, update: GitHubUpdatePullRequest, token?: CancellationToken): Promise<GitHubPullRequest>;
	listPullRequestFiles(repository: GitHubRepository, number: number, page: number, token?: CancellationToken): Promise<GitHubPullRequestFiles>;
	listPullRequestReviews(repository: GitHubRepository, number: number, page: number, token?: CancellationToken): Promise<GitHubPage<GitHubPullRequestReview>>;
	readReviewDiff(repository: GitHubRepository, number: number, commit: string, page: number, token?: CancellationToken): Promise<GitHubReviewDiff>;
	readRepositoryTree(repository: GitHubRepository, reference: string, token?: CancellationToken): Promise<GitHubRepositoryTree>;
	readRepositoryBlob(repository: GitHubRepository, sha: string, token?: CancellationToken): Promise<GitHubRepositoryBlob>;
	readFile(repository: GitHubRepository, commit: string, path: string, token?: CancellationToken): Promise<GitHubFileContent>;
	listReviewThreads(repository: GitHubRepository, number: number, cursor: string | null, token?: CancellationToken): Promise<GitHubReviewThreads>;
	readReviewThreadComments(repository: GitHubRepository, number: number, threadId: string, cursor: string | null, token?: CancellationToken): Promise<GitHubReviewComments>;
	replyReviewThread(repository: GitHubRepository, number: number, threadId: string, body: string, token?: CancellationToken): Promise<GitHubReviewComment>;
	resolveReviewThread(repository: GitHubRepository, number: number, threadId: string, state: GitHubReviewThreadState, token?: CancellationToken): Promise<void>;
	reviewPullRequest(repository: GitHubRepository, number: number, review: GitHubReview, token?: CancellationToken): Promise<GitHubPullRequestReview>;
	mergePullRequest(repository: GitHubRepository, number: number, merge: GitHubMerge, token?: CancellationToken): Promise<GitHubMergeResult>;
	markPullRequestReadyForReview(repository: GitHubRepository, number: number, target: GitHubPullRequestTarget, token?: CancellationToken): Promise<void>;
	disableAutoMerge(repository: GitHubRepository, number: number, target: GitHubPullRequestTarget, token?: CancellationToken): Promise<void>;
	enableAutoMerge(repository: GitHubRepository, number: number, merge: GitHubMerge, token?: CancellationToken): Promise<void>;
	readCheckDetails(repository: GitHubRepository, target: GitHubCheckTarget, page: number, token?: CancellationToken): Promise<GitHubCheckDetails>;
	readCheckLog(repository: GitHubRepository, target: GitHubCheckTarget, token?: CancellationToken): Promise<string>;
	rerunCheck(repository: GitHubRepository, target: GitHubCheckTarget, token?: CancellationToken): Promise<void>;
	readChecks(repository: GitHubRepository, commit: string, page: number, token?: CancellationToken): Promise<GitHubChecks>;
	/** CI status for this PR head, including required checks that have not reported. */
	readPullRequestChecks(repository: GitHubRepository, number: number, headCommit: string, token?: CancellationToken): Promise<GitHubPullRequestChecks>;
	listLabels(repository: GitHubRepository, token?: CancellationToken): Promise<readonly GitHubLabel[]>;
	createLabel(repository: GitHubRepository, label: GitHubLabel, token?: CancellationToken): Promise<GitHubLabel>;
	updateLabelColor(repository: GitHubRepository, label: GitHubLabel, token?: CancellationToken): Promise<GitHubLabel>;
	listAssignees(repository: GitHubRepository, token?: CancellationToken): Promise<readonly string[]>;
}

export const IGitHubService = createServiceIdentifier<IGitHubService>('githubService');
