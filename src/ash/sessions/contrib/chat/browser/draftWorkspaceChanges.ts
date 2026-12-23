import { observeWindowActivity, WindowActivity } from '../../../../workbench/services/userActivity/browser/domActivityTracker.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ISessionChangesService } from '../../../../workbench/services/sessions/common/sessionChangesService.js';
import { ISessionProviderScopeService } from '../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import type { IUntitledChatSession } from '../../../../workbench/services/sessions/common/session.js';
import { getDraftChangesTarget } from '../../../../workbench/contrib/sessionChanges/browser/gitComparisonEditorInput.js';

/** The environment card presents the uncommitted files in this draft's selected checkout. */
export class DraftWorkspaceChanges extends Disposable {
	private readonly button: HTMLButtonElement;
	private readonly label: HTMLSpanElement;
	private target: ReturnType<typeof getDraftChangesTarget>;
	private readonly summaryRequest = this._register(new MutableDisposable());
	private quiet = false;
	private readonly refresh = this._register(new RunOnceScheduler(() => void this.readSummary(), 5000));

	constructor(
		container: HTMLElement,
		private readonly environmentTrigger: HTMLButtonElement,
		@ISessionProviderScopeService private readonly scopes: ISessionProviderScopeService,
		@ISessionChangesService private readonly changes: ISessionChangesService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		const document = container.ownerDocument;
		this.button = h(document, 'button', {
			className: 'ash-sessions-environment-card-trigger ash-sessions-environment-card-changes',
			attributes: { type: 'button' },
		});
		this.button.hidden = true;
		appendIcon(Lxicon.diffChanges, this.button);
		this.label = h(document, 'span');
		this.button.append(this.label);
		container.append(this.button);
		this._register(addDisposableListener(this.button, 'click', () => void this.openDiff()));
		this._register(toDisposable(() => this.button.remove()));
		this._register(observeWindowActivity(document, state => {
			this.quiet = state !== WindowActivity.Active;
			if (this.quiet) {
				this.refresh.cancel();
				this.summaryRequest.clear();
			} else if (this.target) this.refresh.schedule(0);
		}));
	}

	update(draft: IUntitledChatSession | undefined): void {
		const target = getDraftChangesTarget(draft);
		if (structuralEquals(this.target, target)) return;
		this.target = target;
		this.summaryRequest.clear();
		this.refresh.cancel();
		this.setCount(0);
		if (target && !this.quiet) this.refresh.schedule(0);
	}

	private setCount(count: number): void {
		if (count === 0) {
			if (this.button === this.button.ownerDocument.activeElement) this.environmentTrigger.focus();
			this.button.hidden = true;
			return;
		}
		const label = localize({ bundle: 'ash.sessions', key: 'sessions.environment.reviewUncommitted' }, 'Uncommitted Changes ({0})', count);
		if (this.label.textContent !== label) this.label.textContent = label;
		this.button.hidden = false;
	}

	private async readSummary(): Promise<void> {
		const target = this.target;
		if (!target) return;
		const controller = new AbortController();
		this.summaryRequest.value = toDisposable(() => controller.abort());
		try {
			const scope = this.scopes.getProviderScope(target.providerId);
			const result = await scope.services.host.localGit.readWorktreeChanges(target.workspace.root, 'summary', controller.signal);
			if (controller.signal.aborted) return;
			scope.assertCurrent();
			if (result.kind === 'summary') this.setCount(result.files);
		} catch {
			if (!controller.signal.aborted) this.setCount(0);
		} finally {
			if (!controller.signal.aborted && !this.quiet) this.refresh.schedule();
		}
	}

	private async openDiff(): Promise<void> {
		const target = this.target;
		if (!target || this.button.hidden) return;
		const resource = URI.from({ scheme: 'ash-session', path: `/draft/${target.draftId}` });
		try {
			await this.changes.openChangesEditor(resource, { revealIfOpened: true, forceReload: true });
		} catch (error) {
			if (this.target === target && !isCancellationError(error)) this.notifications.error(error instanceof Error ? error : String(error));
		}
	}
}
