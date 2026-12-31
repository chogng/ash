import { Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import type { IGitHubService } from '../../../workbench/contrib/sessions/browser/github/githubService.js';

export const testSessionsGitHubService: IGitHubService = {
	_serviceBrand: undefined,
	onDidChange: Event.None,
	onDidInvokePullRequestAction: Event.None,
	notifyCreatePullRequestInvoked() { },
	getCachedSessionPullRequests: () => undefined,
	getSessionPullRequests: () => [],
	watchSessionPullRequests: () => Disposable.None,
	getSessionIssues: () => [],
	initialize() { },
	attachIssue: async () => { },
	detachIssue: async () => { },
	attachPullRequest: async () => { throw new Error('Unexpected PR attachment'); },
	detachPullRequest: async () => { throw new Error('Unexpected PR removal'); },
	invokePullRequestArtifact: async () => { throw new Error('Unexpected PR artifact action'); },
};
