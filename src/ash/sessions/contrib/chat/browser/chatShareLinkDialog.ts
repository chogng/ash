import { h } from '../../../../base/browser/dom.js';
import { AriaLiveRegion } from '../../../../base/browser/ui/aria/aria.js';
import type { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import {
	defaultChatShareDuration, isChatShareDuration, type ChatShareDuration, type ChatShareLifetime,
} from '../../../../platform/chat/common/chatShare.js';
import type { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions, type WorkbenchDialogHost, workbenchFormConfirmationPresentation } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import './media/chatShareLinkDialog.css';

export interface ChatShareLink {
	readonly url: string;
	readonly expiration?: {
		readonly lifetime: ChatShareLifetime;
		update(duration: ChatShareDuration): Promise<ChatShareLifetime>;
	};
}

interface ShareLinkPreview {
	readonly message: string;
	readonly detail: string;
	readonly chooseDuration?: true;
	publish(duration: ChatShareDuration): Promise<ChatShareLink | undefined>;
}

/** Keeps the preview, publishing status and address in a single modal. */
export async function showChatShareLink(
	container: HTMLElement, clipboard: IClipboardService, title: string, content: ShareLinkPreview | ChatShareLink,
	isCurrent: () => boolean = () => true,
	hostService?: WorkbenchDialogHost,
): Promise<void> {
	if (!isCurrent()) return;
	using resources = new DisposableStore();
	const document = container.ownerDocument;
	const preview = 'publish' in content ? content : undefined;
	let link = 'url' in content ? content : undefined;
	let lifetime = link?.expiration?.lifetime;
	let busy = false;
	const message = h(document, 'p', { className: 'ash-dialog-message' }, preview?.message ?? '');
	const detail = h(document, 'div', undefined, preview?.detail ?? link?.url ?? '');
	const feedback = h(document, 'p', { className: 'ash-dialog-message', attributes: { role: 'status' } });
	const durationLabel = localize('sessions.chat.shareDuration', 'Valid for');
	const durationRow = preview?.chooseDuration || link?.expiration
		? h(document, 'div', { className: 'ash-share-duration' }, h(document, 'span', undefined, durationLabel)) : undefined;
	const durationPicker = durationRow && resources.add(new SelectBox(durationRow, {
		ariaLabel: durationLabel,
		presentation: 'field',
		options: [
			{ value: '24h', label: localize('sessions.chat.shareDuration24h', '24 hours') },
			{ value: '7d', label: localize('sessions.chat.shareDuration7d', '7 days') },
			{ value: '30d', label: localize('sessions.chat.shareDurationMonth', '1 month') },
			{ value: 'permanent', label: localize('sessions.chat.shareDurationPermanent', 'Permanent') },
		],
		selectedValue: lifetime?.duration ?? defaultChatShareDuration,
	}, defaultSelectBoxStyles));
	const createLabel = localize('sessions.chat.createShareLink', 'Create Link');
	const copyLabel = localize('sessions.chat.shareCopyLink', 'Copy Link');
	const closeLabel = localize('sessions.chat.shareClose', 'Close');
	const announcementsHost = h(document, 'div');
	const announcements = resources.add(new AriaLiveRegion(document, announcementsHost));
	let primary: Button;
	let close: Button;
	const dialog = resources.add(new Dialog(container, title, [
		link ? copyLabel : createLabel,
		link ? closeLabel : localize('dialog.cancel', 'Cancel'),
	], createWorkbenchDialogOptions({
		...workbenchFormConfirmationPresentation(),
		type: 'none',
		cancelId: 1,
		canClose: () => !busy,
		disableDefaultAction: true,
		detailElement: detail,
		renderBody: body => body.append(message, feedback, announcementsHost),
		renderFooter: durationRow ? footer => footer.append(durationRow) : undefined,
		buttonOptions: [
			{ styleButton: button => { primary = button; }, run: () => { void runPrimary(); } },
			{ styleButton: button => { close = button; } },
		],
	}, hostService)));
	function renderLifetime(value: ChatShareLifetime): void {
		lifetime = value;
		if (!durationPicker || !durationRow) return;
		durationPicker.value = value.duration;
		durationRow.title = value.expiresAt === null ? '' : localize('sessions.chat.shareExpiresAt', 'Expires on {0}',
			new Date(value.expiresAt).toLocaleString(getNLSLanguage()));
	}
	function renderLink(value: ChatShareLink): void {
		message.hidden = true;
		detail.textContent = value.url;
		detail.classList.add('ash-dialog-resource');
		primary.label = copyLabel;
		close.label = closeLabel;
		if (value.expiration) renderLifetime(value.expiration.lifetime);
	}
	function setBusy(value: boolean): void {
		busy = value;
		primary.enabled = close.enabled = !value;
		if (durationPicker) durationPicker.enabled = !value;
	}
	async function updateLifetime(expiration: NonNullable<ChatShareLink['expiration']>, duration: ChatShareDuration): Promise<void> {
		setBusy(true);
		feedback.textContent = '';
		try {
			renderLifetime(await expiration.update(duration));
			announcements.status(localize('sessions.chat.shareDurationUpdated', 'Share link duration updated.'));
		} catch (error) {
			if (lifetime) renderLifetime(lifetime);
			feedback.textContent = toErrorMessage(error);
		} finally {
			setBusy(false);
			if (isCurrent()) durationPicker?.focus();
			else await dialog.requestClose();
		}
	}
	if (durationPicker) resources.add(durationPicker.onDidSelect(({ value }) => {
		if (!busy && isCurrent() && link?.expiration && value !== lifetime?.duration && isChatShareDuration(value)) {
			void updateLifetime(link.expiration, value);
		}
	}));
	async function runPrimary(): Promise<void> {
		if (busy) return;
		if (!isCurrent()) { await dialog.requestClose(); return; }
		setBusy(true);
		feedback.textContent = '';
		let shouldClose = false;
		try {
			if (!link && preview) {
				feedback.textContent = localize('sessions.chat.shareCreating', 'Creating share link…');
				const selected = durationPicker?.value;
				link = await preview.publish(isChatShareDuration(selected) ? selected : defaultChatShareDuration);
				if (!link || !isCurrent()) { shouldClose = true; return; }
				dialog.updateMessage(localize('sessions.chat.shareCreated', 'Share link created'));
				renderLink(link);
				feedback.textContent = '';
			}
			if (link) {
				await clipboard.writeText(link.url);
				announcements.status(localize('sessions.chat.shareCopied', 'Share link copied.'));
			}
		} catch (error) {
			feedback.textContent = link ? localize('sessions.chat.shareCopyFailed', 'Copy the share link manually.') : toErrorMessage(error);
		} finally {
			setBusy(false);
			if (shouldClose || !isCurrent()) await dialog.requestClose();
			else primary.focus();
		}
	}
	if (link) renderLink(link);
	await dialog.show();
}
