import { DeferredPromise } from '../../../../base/common/async.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IAccountService, type AccountLoginCompletion } from '../../../../platform/accounts/common/accountService.js';
import { AppServerRemoteError } from '../../../../platform/agentHost/common/appServerError.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ILocalizationService } from '../../localization/common/localizationService.js';
import type { GitHubAccessRequest, IGitHubConnectionService } from '../common/gitHubConnectionService.js';

/** Coordinates one GitHub login across the Welcome editor and account menu. */
export class GitHubConnectionService extends Disposable implements IGitHubConnectionService {
	declare readonly _serviceBrand: undefined;
	private isStarting = false;
	private cancelRequested = false;
	private loginId: string | undefined;
	private accessCompletion: DeferredPromise<void> | undefined;
	// A completion may arrive while the browser handoff still holds the start response.
	private readonly completedWhileStarting = new Map<string, AccountLoginCompletion>();

	constructor(
		@IAccountService private readonly accounts: IAccountService,
		@IDialogService private readonly dialogs: IDialogService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@ILocalizationService private readonly localization: ILocalizationService,
		@ILogService private readonly log: ILogService,
	) {
		super();
		this._register(this.accounts.onDidCompleteLogin(completion => this.complete(completion)));
	}

	get isConnecting(): boolean {
		return this.isStarting || this.loginId !== undefined;
	}

	async connect(target: string | GitHubAccessRequest = 'github.com'): Promise<void> {
		if (this.isConnecting || this.isDisposed) return;
		this.isStarting = true;
		this.cancelRequested = false;
		try {
			const challenge = await this.accounts.startLogin(typeof target !== 'string' ? target
				: target === 'github.com' ? { type: 'gitHubBrowser' } : { type: 'gitHubEnterpriseBrowser', host: target });
			this.isStarting = false;
			const completion = this.completedWhileStarting.get(challenge.loginId);
			this.completedWhileStarting.clear();
			if (this.cancelRequested || this.isDisposed) {
				if (challenge.type !== 'connected') await this.accounts.cancelLogin(challenge.loginId).catch(this.logCancellationError);
				return;
			}
			if (challenge.type === 'connected') {
				void this.dialogs.info(this.label('account.githubAlreadyConnected', 'GitHub is already connected.')).catch(this.logDialogError);
				return;
			}
			if (challenge.type !== 'browser') throw new Error('GitHub browser login returned a different challenge');
			this.loginId = challenge.loginId;
			if (completion) {
				this.complete(completion);
				return;
			}
			const pending = this.accessCompletion = typeof target !== 'string' ? new DeferredPromise<void>() : undefined;
			this.accessibility.status(this.label('account.githubAuthorizeInBrowser', 'Authorize Ash in your browser to connect GitHub.'));
			await pending?.p;
		} catch (error) {
			this.isStarting = false;
			this.completedWhileStarting.clear();
			if (this.cancelRequested || this.isDisposed || isCancellationError(error)) return;
			const message = error instanceof AppServerRemoteError && error.errorName === 'AccountUnavailable'
				? this.label('account.githubUnavailable', 'GitHub connection is unavailable. Check this build’s GitHub configuration.')
				: this.label('account.githubConnectionFailed', 'Could not connect GitHub. Try again.');
			void this.dialogs.error(message).catch(this.logDialogError);
		}
	}

	async cancel(): Promise<void> {
		if (this.isStarting) {
			this.cancelRequested = true;
			return;
		}
		const loginId = this.loginId;
		this.loginId = undefined;
		this.finishAccess();
		if (loginId) await this.accounts.cancelLogin(loginId).catch(this.logCancellationError);
	}

	private complete(completion: AccountLoginCompletion): void {
		if (completion.loginId !== this.loginId) {
			if (this.isStarting) this.completedWhileStarting.set(completion.loginId, completion);
			return;
		}
		this.loginId = undefined;
		this.finishAccess();
		if (completion.status.type === 'cancelled') return;
		if (completion.status.type === 'succeeded') {
			this.accessibility.status(this.label('account.githubConnected', 'GitHub account connected.'));
		} else {
			void this.dialogs.error(this.label('account.githubConnectionFailed', 'Could not connect GitHub. Try again.')).catch(this.logDialogError);
		}
	}

	private finishAccess(): void {
		void this.accessCompletion?.complete();
		this.accessCompletion = undefined;
	}

	private readonly logCancellationError = (error: unknown) => this.log.error('github', 'Could not cancel GitHub login', error);
	private readonly logDialogError = (error: unknown) => this.log.error('github', 'Could not show GitHub connection dialog', error);

	private label(key: string, fallback: string): string {
		return this.localization.translate('ash', key, fallback);
	}

	protected override disposeCore(): void {
		const loginId = this.loginId;
		this.loginId = undefined;
		this.finishAccess();
		if (loginId) void this.accounts.cancelLogin(loginId).catch(this.logCancellationError);
		super.disposeCore();
	}
}
