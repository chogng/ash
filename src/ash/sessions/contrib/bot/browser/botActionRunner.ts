import { addDisposableListener } from '../../../../base/browser/dom.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IObservable } from '../../../../base/common/observable.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IBotsViewState, type BotsViewState } from './botsViewState.js';

/** Navigation retires pending dialogs and submissions without changing their original recipient. */
export class BotActionRunner extends Disposable {
	private readonly pendingAction = this._register(new MutableDisposable());

	constructor(
		private readonly visible: IObservable<boolean>,
		@IBotsViewState private readonly bots: BotsViewState,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionsService private readonly sessionViews: ISessionsService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@INotificationService private readonly notifications: INotificationService,
	) { super(); }

	get busy(): boolean { return !!this.pendingAction.value; }
	cancel(): void { this.pendingAction.clear(); }

	async run<T>(bot: string, action: (isCurrent: () => boolean, token: CancellationToken) => Promise<T>,
		submission?: { readonly signal?: AbortSignal; }, requiresAI = true): Promise<T | undefined> {
		if (submission?.signal?.aborted || !this.visible.get() || this.pendingAction.value || this.bots.activeBot.get() !== bot || requiresAI && this.configuration.getValue<boolean>(ChatAIDisabledSettingId)) return undefined;
		const source = new CancellationTokenSource();
		using cancellation = submission?.signal && addDisposableListener(submission.signal, 'abort', () => source.cancel());
		const navigationRevision = this.sessionViews.navigationRevision;
		const selectionRevision = this.sessions.navigationRevision;
		const lifetime = this.pendingAction.value = toDisposable(() => source.dispose(true));
		const isCurrent = () => !source.token.isCancellationRequested && this.pendingAction.value === lifetime && this.visible.get() && this.bots.activeBot.get() === bot
			&& navigationRevision === this.sessionViews.navigationRevision && selectionRevision === this.sessions.navigationRevision
			&& (!requiresAI || !this.configuration.getValue<boolean>(ChatAIDisabledSettingId));
		try {
			return await action(isCurrent, source.token);
		} catch (error) {
			if (submission) throw error;
			if (isCurrent() && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
			return undefined;
		} finally {
			if (this.pendingAction.value === lifetime) this.pendingAction.clear();
		}
	}
}
