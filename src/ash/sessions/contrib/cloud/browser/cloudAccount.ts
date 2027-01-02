import { localize } from '../../../../nls.js';
import { parseCloudServerOrigin } from '../../../../platform/cloud/common/cloud.js';
import type { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import type { ICloudService } from '../../../services/cloud/browser/cloud.js';

/** The account menu and Settings share the same trusted entry and verification prompts. */
export class CloudAccountPrompts {
	constructor(
		private readonly cloud: ICloudService,
		private readonly input: IQuickInputService,
		private readonly dialogs: IDialogService,
	) { }

	private async directory(): Promise<string | undefined> {
		const packaged = await this.cloud.accountDirectory();
		if (packaged) return packaged;
		const value = await this.input.input({
			title: localize('sessions.cloud.entry', 'Account server'),
			placeHolder: localize('sessions.cloud.trustEntry', 'Enter the trusted HTTPS address provided by your administrator.'),
			validateInput: async text => this.parseDirectory(text) ? undefined : localize('sessions.cloud.https', 'Enter an HTTPS domain without a path.'),
		});
		return value ? this.parseDirectory(value) : undefined;
	}

	private parseDirectory(value: string): string | undefined {
		const text = value.trim();
		const origin = parseCloudServerOrigin(text.includes('://') ? text : 'https://' + text);
		return origin?.startsWith('https://') ? origin : undefined;
	}

	private async newPassword(): Promise<string | undefined> {
		const hint = localize('sessions.cloud.passwordHint', 'Use 15–128 characters.');
		const value = await this.input.input({
			title: localize('sessions.cloud.newPassword', 'New password'), password: true, placeHolder: hint,
			validateInput: async text => text.trim() && [...text].length >= 15 && [...text].length <= 128 ? undefined : hint,
		});
		if (!value) return undefined;
		return this.input.input({
			title: localize('sessions.cloud.confirmPassword', 'Confirm password'), password: true,
			validateInput: async text => text === value ? undefined : localize('sessions.cloud.mismatch', 'Passwords do not match.'),
		});
	}

	private async emailCode(email: string, reset: boolean, retry: boolean): Promise<string | undefined> {
		const hint = localize('sessions.cloud.codeFormat', 'Enter the 8-digit code. It expires in 10 minutes.');
		const code = await this.input.input({
			title: reset ? localize('sessions.cloud.resetCode', 'If {0} is verified, a reset code will arrive by email.', email)
				: localize('sessions.cloud.verifyCode', 'Check {0} for a verification code', email),
			password: true, placeHolder: hint,
			validationMessage: retry ? localize('sessions.cloud.codeRetry', 'Invalid or expired code. Try again or cancel and request another after one minute.') : undefined,
			validateInput: async text => /^\d{8}$/u.test(text.trim()) ? undefined : hint,
		});
		return code?.trim();
	}

	async signIn(kind: 'login' | 'reset'): Promise<void> {
		if (kind === 'login' && !this.cloud.personal && this.cloud.origin && !(await this.dialogs.confirm({
			custom: true,
			message: localize('sessions.cloud.switchPersonal', 'Switch to a personal space?'),
			detail: localize('sessions.cloud.switchPersonalDetail', 'Signing in will replace the saved connection to {0}. Files on that server will stay there.', this.cloud.origin),
			primaryButton: localize('sessions.cloud.login', 'Sign in'),
		})).confirmed) return;
		const directory = await this.directory();
		if (!directory) return;
		const { mailReady } = await this.cloud.account({ kind: 'options', directory });
		if (kind !== 'login' && !mailReady) throw new Error(localize('sessions.cloud.noMail', 'Email verification is unavailable. Ask the administrator to configure SMTP in Cloud Web.'));
		const title = kind === 'reset' ? localize('sessions.cloud.reset', 'Reset password') : localize('sessions.cloud.login', 'Sign in');
		const email = (await this.input.input({
			title: title + ' · ' + directory, placeHolder: localize('sessions.cloud.email', 'Email address'),
			validateInput: async text => /^[^@\s]+@[^@\s]+$/u.test(text.trim()) && text.trim().length <= 254 ? undefined : localize('sessions.cloud.emailFormat', 'Enter a valid email address.'),
		}))?.trim();
		if (!email) return;
		let password: string | undefined;
		if (kind === 'login') {
			password = await this.input.input({
				title: email + ' · ' + directory, password: true, placeHolder: localize('sessions.cloud.password', 'Password'),
			});
			if (!password || (await this.cloud.account({ kind, directory, email, password })).status !== 428) return;
		} else {
			await this.cloud.account({ kind: 'code', directory, email, purpose: 'reset' });
		}
		for (let attempt = 0; attempt < 5; attempt++) {
			const code = await this.emailCode(email, kind === 'reset', attempt > 0);
			if (!code) return;
			password ??= await this.newPassword();
			if (!password) return;
			const result = await this.cloud.account({ kind, directory, email, password, code });
			if (result.status === 422 || result.status === 428) continue;
			if (kind === 'reset') await this.dialogs.info(localize('sessions.cloud.resetDone', 'Password reset. Sign in again with your new password on each device.'));
			return;
		}
		throw new Error(localize('sessions.cloud.codeExpired', 'Request a new verification code and try again.'));
	}

	async changePassword(accountId: string): Promise<void> {
		const password = await this.input.input({
			title: localize('sessions.cloud.currentPassword', 'Current password'), password: true,
			placeHolder: localize('sessions.cloud.passwordNotice', 'Changing your password signs out other devices.'),
		});
		if (!password) return;
		const newPassword = await this.newPassword();
		if (!newPassword) return;
		await this.cloud.account({ kind: 'password', accountId, password, newPassword });
		await this.dialogs.info(localize('sessions.cloud.passwordChanged', 'Password changed. Other devices have been signed out.'));
	}

	async signOut(accountId: string): Promise<void> {
		if (this.cloud.accountId !== accountId) return;
		const { confirmed } = await this.dialogs.confirm({
			custom: true,
			message: localize('sessions.cloud.confirmSignOut', 'Sign out of Ash Cloud?'),
			detail: localize('sessions.cloud.signOutDetail', 'Sign out of {0} on this device. Files, shared links and other devices will be unaffected.', this.cloud.email),
			primaryButton: localize('sessions.cloud.logout', 'Sign out'),
		});
		if (confirmed && this.cloud.accountId === accountId) await this.cloud.account({ kind: 'logout', accountId });
	}
}
