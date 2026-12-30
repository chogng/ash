import { isHTMLElement } from '../../../../base/browser/dom.js';
import type { IAction } from '../../../../base/common/actions.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { GitRepositoryContext } from '../../../../platform/git/common/localGitService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IChangesPullRequestService } from '../../../../workbench/contrib/sessionChanges/browser/changesActionBar.js';
import { ArtifactDetailsContextView } from '../../../../workbench/contrib/sessions/browser/chat/artifactDetailsContextView.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { IChangesPickerState } from '../../../../workbench/contrib/sessions/common/changesViewService.js';
import { ISessionProviderScopeService } from '../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { chatExecutionWorkspace } from '../../../../workbench/services/sessions/common/session.js';
import { CreatePullRequestContextView } from './createPullRequestContextView.js';
import { PullRequestFollowUpWidget } from '../../../../workbench/contrib/sessions/browser/github/pullRequestFollowUpWidget.js';

/** Each visible Changes editor owns its repository selection, forms and in-flight artifact picker. */
export class ChangesPullRequestService implements IChangesPullRequestService {
	declare readonly _serviceBrand: undefined;
	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ISessionsService private readonly sessions: ISessionsService,
		@IGitHubService private readonly github: IGitHubService,
		@ISessionProviderScopeService private readonly scopes: ISessionProviderScopeService,
	) { }

	getActions(resource: URI, state: IObservable<IChangesPickerState>, lifetime: DisposableStore): IObservable<readonly IAction[]> {
		const result = observableValue<readonly IAction[]>(this, []);
		const sessionId = resource.path.slice(1);
		const threadId = new URLSearchParams(resource.query).get('thread');
		const current = () => {
			const selected = this.sessions.codeHost.selection.get();
			return selected?.kind === 'session' && selected.active.session.sessionId === sessionId && selected.active.threadId === threadId
				? selected.active.session : undefined;
		};
		const session = current();
		if (!session || !threadId) return result;
		const workspace = chatExecutionWorkspace(session, session.getChat(threadId));
		const form = lifetime.add(new MutableDisposable<CreatePullRequestContextView>());
		const details = lifetime.add(new MutableDisposable<ArtifactDetailsContextView>());
		const cancellation = lifetime.add(new CancellationTokenSource());
		const request = new AbortController();
		lifetime.add(toDisposable(() => { cancellation.cancel(); request.abort(); }));
		lifetime.add(this.github.watchSessionPullRequests([sessionId]));
		let repositories: readonly GitRepositoryContext[] = [];
		let previous: string | undefined;
		let anchor: HTMLElement | undefined;
		let choosing = false;

		const update = () => {
			if (lifetime.isDisposed || request.signal.aborted) return;
			const repositoryId = state.get().repositoryId;
			const selected = repositories.filter(repo => !repositoryId || repo.id === repositoryId);
			const requests = this.github.getSessionPullRequests(sessionId).filter(pr =>
				(pr.state === 'open' || pr.state === 'draft') && pr.artifact && pr.recordedReference?.isArtifact && (!repositoryId || selected.some(repo =>
					repo.remotes.some(({ identity }) => identity && identity.host.toLowerCase() === pr.recordedReference!.repository.host.toLowerCase()
						&& identity.owner.toLowerCase() === pr.owner.toLowerCase() && identity.repository.toLowerCase() === pr.repo.toLowerCase()))));
			const canCreate = selected.some(repo => repo.head.type === 'branch' && repo.head.objectId && repo.remotes.some(remote => remote.identity?.provider === 'github'));
			const key = JSON.stringify([repositoryId, canCreate, requests.map(pr => [pr.artifact!.id, pr.headCommit, pr.state, pr.autoMerge])]);
			if (key === previous) return;
			previous = key;
			form.clear();
			details.value?.close();
			const valid = (target: unknown): target is HTMLElement => !request.signal.aborted && previous === key && !!current()
				&& isHTMLElement(target) && target.isConnected;
			const actions: IAction[] = requests.map(pr => {
				const label = localize('sessions.github.artifactActionsLabel', 'Pull request actions for {0}/{1} #{2}', pr.owner, pr.repo, pr.number);
				const id = pr.state === 'draft' ? 'pr-mark-ready' : pr.autoMerge ? 'pr-disable-auto-merge' : 'pr-merge';
				const title = pr.state === 'draft' ? localize('sessions.github.markReady', 'Mark ready for review')
					: pr.autoMerge ? localize('sessions.github.disableAutoMerge', 'Disable auto-merge')
						: localize('sessions.github.mergeAction', 'Merge #{0}…', pr.number);
				return {
					id: requests.length === 1 ? id : id + ':' + pr.artifact!.id, label: title,
					tooltip: id === 'pr-merge' ? label : title + ' · ' + label, enabled: true,
					run: async target => {
						if (!valid(target) || choosing) return;
						choosing = true;
						try {
							if (anchor !== target) {
								anchor = target;
								details.value = this.instantiation.createInstance(ArtifactDetailsContextView, target);
							}
							await this.github.invokePullRequestArtifact(sessionId, pr, (binding, token) => {
								if (!valid(target) || binding.artifact.id !== pr.artifact!.id) return Promise.resolve(undefined);
								return details.value!.choose(binding, (container, cardState) =>
									this.instantiation.createInstance(PullRequestFollowUpWidget, container, { sessionId, id: binding.artifact.id, cardState }), token);
							}, threadId, request.signal);
						} finally {
							choosing = false;
						}
					},
				};
			});
			if (canCreate && !requests.length) {
				const label = localize('sessions.changes.createPR', 'Create pull request');
				actions.push({
					id: 'create-pr', label, tooltip: label, enabled: true,
					run: async target => {
						if (!valid(target) || form.value && !form.value.isDisposed) return;
						const view = form.value = this.instantiation.createInstance(CreatePullRequestContextView);
						try { await view.show(target, repositoryId); }
						catch (error) { view.dispose(); throw error; }
					},
				});
			}
			result.set(actions);
		};
		lifetime.add(state.onDidChange(update));
		lifetime.add(this.github.onDidChange(update));
		update();
		if (workspace) {
			const read = async () => {
				const scope = this.scopes.getScope(sessionId);
				const contexts = await scope.services.host.localGit.readRepositoryContexts({
					sessionId: scope.backendIdentity(sessionId), path: workspace.root,
				}, cancellation.token);
				scope.assertCurrent();
				repositories = contexts;
				update();
			};
			// A session without a Git provider can still have recorded PR artifacts.
			void read().catch(() => { });
		}
		return result;
	}
}
