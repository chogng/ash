import { getWindow, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { appendDropdownIndicator, DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { IAction } from '../../../../base/common/actions.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import type { Icon } from '../../../../base/common/icon.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { getNLSLanguage, localize, localize2 } from '../../../../nls.js';
import { ashCloudSection, ashCloudServer, cloudOrigin } from '../../../../platform/ashCloud/common/ashCloud.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { OpenSettingsCommandId } from '../../../../workbench/contrib/preferences/common/preferences.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { shareDefaultDays, type IShareLink } from '../common/share.js';
import { IShareService, type IShareSource } from './shareService.js';
import './media/shareDialog.css';

export const shareCommand = {
	id: 'sessions.share', title: localize2('sessions.titlebar.share', 'Share'), icon: Lxicon.share,
	tooltip: localize2('sessions.share.detail', 'Share or export. New links expire after {0} days by default.', shareDefaultDays),
};

const pending = observableValue<ReadonlySet<string>>('sharing', new Set());
export const sharingResources: IObservable<ReadonlySet<string>> = pending;

const defaultDuration = shareDefaultDays * 86400;

function durations() {
	return new Map([
		[3600, localize('sessions.share.hour', '1 hour')],
		[86400, localize('sessions.share.day', '24 hours')],
		[defaultDuration, localize('sessions.share.week', '7 days')],
		[30 * 86400, localize('sessions.share.month', '30 days')],
		[0, localize('sessions.share.noExpiration', 'No expiration')],
	]);
}

/** A catalog item can defer opening its model until the Share command runs. */
export type ShareTarget = IShareSource | {
	readonly resource: URI;
	withSource(run: (source: IShareSource) => Promise<void>): Promise<void>;
};

export function runShare(accessor: ServicesAccessor, target?: unknown) {
	if (!target || typeof target !== 'object') return;
	const source = ('shareSource' in target ? target.shareSource : target) as ShareTarget | undefined;
	if (!source || !URI.isUri(source.resource)) return;
	if ('withSource' in source) {
		if (typeof source.withSource !== 'function') return;
		const services = accessor.get(IInstantiationService);
		return source.withSource(value => services.invokeFunction(share, value));
	}
	if (typeof source.render !== 'function') return;
	return share(accessor, source);
}

export async function share(accessor: ServicesAccessor, source: IShareSource): Promise<void> {
	const key = source.resource.toString();
	if (pending.get().has(key) || source.isCurrent?.() === false) return;
	const dialogs = accessor.get(IDialogService);
	pending.set(new Set(pending.get()).add(key), undefined);
	try {
		await showShareDialog(accessor, source);
	} catch (error) {
		if (!isCancellationError(error)) await dialogs.error(toErrorMessage(error));
	} finally {
		const remaining = new Set(pending.get());
		remaining.delete(key);
		pending.set(remaining, undefined);
	}
}

/** Inspecting the draft and exporting files never create or update a public copy. */
async function showShareDialog(accessor: ServicesAccessor, source: IShareSource): Promise<void> {
	const configuration = accessor.get(IConfigurationService);
	const server = cloudOrigin(configuration.getValue(ashCloudServer));
	const commands = accessor.get(ICommandService);
	let connect = false;
	const provider = accessor.get(IShareService).getShareProvider(source);
	const dialogs = accessor.get(IDialogService);
	const clipboard = accessor.get(IClipboardService);
	const opener = accessor.get(IOpenerService);
	const host = accessor.get(IHostService);
	const menus = accessor.get(IContextMenuService);
	const container = accessor.get(ILayoutService).activeContainer;
	const document = container.ownerDocument;
	const navigator = getWindow(container).navigator;
	const { title } = source;
	const current = () => server === cloudOrigin(configuration.getValue(ashCloudServer)) && source.isCurrent?.() !== false;
	const canRender = () => source.canRender?.() ?? true;
	let link: IShareLink | undefined;
	let resolved = false;
	using resources = new DisposableStore();
	const controller = new AbortController();
	const options = durations();
	let seconds = defaultDuration;
	let busy = false;
	let closeAfterAction = false;
	const buttons: Button[] = [];
	function button(parent: HTMLElement, label: string, icon?: Icon, run?: () => Promise<void>, primary = false): Button {
		const control = resources.add(new Button(parent, {
			...defaultButtonStyles, label, icon, presentation: primary ? 'primary' : 'quiet',
			onClick: run ? () => void perform(run) : undefined,
		}));
		buttons.push(control);
		return control;
	}

	const preview = h(document, 'div', { className: 'ash-share-preview', attributes: { 'aria-hidden': 'true' } });
	appendIcon(source.icon ?? Lxicon.file, preview);
	const summary = h(document, 'div', { className: 'ash-share-summary' }, h(document, 'strong', undefined, title));
	if (source.description) summary.append(h(document, 'div', { className: 'ash-share-detail' }, source.description));
	const file = h(document, 'div', { className: 'ash-share-row ash-share-file' }, preview, summary);
	const statusIcon = h(document, 'span', { className: 'ash-share-symbol', attributes: { 'aria-hidden': 'true' } });
	const audience = h(document, 'div');
	const detail = h(document, 'div', { className: 'ash-share-detail' });
	const access = h(document, 'div', { className: 'ash-share-row' }, statusIcon, h(document, 'div', undefined, audience, detail));
	const previewText = h(document, 'div', { className: 'ash-share-preview-text', attributes: { tabindex: '0', role: 'region', 'aria-label': title } }, source.previewText ?? '');
	previewText.hidden = true;
	const clock = h(document, 'span', { className: 'ash-share-symbol', attributes: { 'aria-hidden': 'true' } });
	appendIcon(Lxicon.clockface, clock);
	const expiry = h(document, 'div', { className: 'ash-share-row' }, clock, h(document, 'span', undefined, localize('sessions.share.expiration', 'Expiration')));
	const duration = button(expiry, options.get(seconds)!);
	appendDropdownIndicator(duration.element, { compactIndicator: true });
	resources.add(new DropdownMenu(duration.element, () => Array.from(options, ([value, label]) => ({
		id: 'sessions.share.duration.' + value, label, enabled: true, tooltip: '', checked: link ? !link.expiresAt && value === 0 : value === seconds,
		run: () => perform(async () => {
			if (link) link = await provider.setExpiration(link, value);
			else seconds = value;
		}),
	})), menus));

	const url = h(document, 'div', { className: 'ash-share-url' });
	const address = h(document, 'span', { className: 'ash-share-address' });
	url.append(address);
	const open = button(url, localize('sessions.share.open', 'Open link'), Lxicon.linkExternal, async () => {
		if (link) await opener.open(URI.parse(link.url), { openExternal: true, allowCommands: false, fromUserGesture: true });
	});
	const system = navigator.share ? button(url, localize('sessions.share.system', 'System share'), Lxicon.share, async () => {
		if (link) await navigator.share({ title, url: link.url });
	}) : undefined;
	const manage = h(document, 'div', { className: 'ash-share-manage' });
	const update = button(manage, localize('sessions.share.update', 'Update shared copy'), Lxicon.refresh, async () => {
		if (!link || !provider.update || !canRender()) return;
		const { confirmed } = await dialogs.confirm({
			custom: true, message: localize('sessions.share.confirmUpdate', 'Update the shared copy?'),
			detail: localize('sessions.share.updateDetail', 'The current version will replace the public copy. The link and expiration stay the same.'),
			primaryButton: localize('sessions.share.updateNow', 'Update'),
		});
		if (!confirmed || !current()) return;
		const updated = await provider.update(link);
		if (!updated) return;
		link = updated;
		feedback.textContent = localize('sessions.share.updated', 'Shared copy updated.');
	});
	const stopLabel = localize('sessions.share.stop', 'Stop sharing');
	const stop = button(manage, stopLabel, undefined, async () => {
		if (!link) return;
		const { confirmed } = await dialogs.confirm({
			custom: true, destructive: true, message: localize('sessions.share.confirmStop', 'Stop sharing?'),
			detail: localize('sessions.share.stopDetail', 'The link will stop working. The original stays in Ash. Sharing again creates a new link.'),
			primaryButton: stopLabel,
		});
		if (!confirmed || !current()) return;
		await provider.stopSharing(link);
		link = undefined;
		if (!provider.update) {
			closeAfterAction = true;
			return;
		}
		seconds = defaultDuration;
		feedback.textContent = localize('sessions.share.stopped', 'Sharing stopped. The old link no longer works.');
		primary.focus();
	});
	stop.element.classList.add('ash-share-stop');
	const feedback = h(document, 'div', { className: 'ash-share-feedback', attributes: { role: 'status' } });
	const controls = h(document, 'div', { className: 'ash-share-controls' }, access, previewText, expiry, url, manage, feedback);
	const footer = h(document, 'div', { className: 'ash-share-actions' });
	const actions = source.exportActions;
	if (actions?.length) {
		const download = button(footer, localize('sessions.share.export', 'Export'), Lxicon.downloadTray);
		appendDropdownIndicator(download.element, { compactIndicator: true });
		resources.add(new DropdownMenu(download.element, () => actions.map((action): IAction => ({
			id: action.id, label: action.label, tooltip: action.tooltip, icon: action.icon, enabled: action.enabled,
			run: async () => {
				if (busy || !current() || !action.enabled) return;
				await dialog.requestClose();
				if (current()) await action.run();
			},
		})), menus));
	}
	const create = server ? localize('sessions.share.create', 'Create and copy link') : localize('sessions.cloud.connect', 'Connect to Ash Cloud');
	const primary = button(footer, create, Lxicon.link, async () => {
		if (!server) {
			connect = closeAfterAction = true;
			return;
		}
		if (!resolved) return loadLink();
		if (link?.expiresAt && link.expiresAt <= Date.now()) {
			link = await provider.getShareLink();
			if (!link) {
				feedback.textContent = localize('sessions.share.expired', 'This link has expired. Share again to create a new link.');
				return;
			}
		}
		if (!link) {
			primary.label = localize('sessions.share.creating', 'Creating link…');
			link = await provider.provideShare(seconds);
		}
		if (!link || !current()) return;
		await clipboard.writeText(link.url);
		feedback.textContent = localize('sessions.share.linkCopied', 'Share link copied to clipboard.');
	}, true);

	const dialog = resources.add(new Dialog(container, shareCommand.title.value, [], createWorkbenchDialogOptions({
		layout: 'form', type: 'none', extraClasses: ['ash-share-dialog'],
		disableDefaultAction: true, canClose: () => !busy,
		renderBody: body => body.append(file, controls),
		renderFooter: element => element.append(footer),
	}, host)));

	// Keep local exports available while recovering a previous upload or checking an expired link.
	async function loadLink() {
		primary.hidden = true;
		expiry.hidden = url.hidden = manage.hidden = true;
		audience.textContent = localize('sessions.share.checking', 'Checking link…');
		try {
			link = await provider.getShareLink();
			resolved = true;
		} catch (error) {
			if (controller.signal.aborted) return;
			audience.textContent = toErrorMessage(error);
			primary.label = localize('sessions.share.retry', 'Retry');
		}
		if (controller.signal.aborted) return;
		primary.hidden = false;
		if (!current()) await dialog.requestClose();
		else if (resolved) refresh();
	}

	function refresh() {
		if (!resolved) return;
		if (!server) {
			audience.textContent = create;
			detail.textContent = localize('sessions.cloud.setup', 'Choose a server in Settings before creating a share link.');
			primary.enabled = true;
			return;
		}
		expiry.hidden = false;
		statusIcon.replaceChildren();
		appendIcon(link && !source.accessDetail ? Lxicon.browserExplore : Lxicon.lock, statusIcon);
		audience.textContent = source.accessDetail ?? (link ? localize('sessions.share.public', 'Anyone with the link can view') : localize('sessions.share.private', 'No public link yet'));
		previewText.hidden = !!link || !source.previewText;
		detail.textContent = source.accessDetail ? '' : link && !provider.update
			? localize('sessions.share.immutable', 'This read-only snapshot stays the same when the original changes.')
			: link ? localize('sessions.share.snapshot', 'No sign-in required. Later edits stay private until shared.')
				: localize('sessions.share.visibility', 'Anyone with the link will be able to view this version without signing in.');
		duration.label = !link ? options.get(seconds)! : link.expiresAt
			? localize('sessions.share.expires', 'Expires {0}', new Date(link.expiresAt).toLocaleString(getNLSLanguage(), { dateStyle: 'medium', timeStyle: 'short' }))
			: options.get(0)!;
		url.hidden = manage.hidden = !link;
		const webLink = link && /^https?:\/\//iu.test(link.url);
		open.hidden = !webLink;
		if (system) system.hidden = !webLink;
		address.textContent = link?.url ?? '';
		update.hidden = !provider.update;
		update.enabled = canRender();
		primary.label = link ? localize('sessions.share.copyLink', 'Copy link') : create;
		primary.enabled = !!link || canRender();
		if (!primary.enabled && !feedback.textContent) feedback.textContent = localize('sessions.share.empty', 'Add visible content before sharing.');
	}

	async function perform(run: () => Promise<void>) {
		if (busy) return;
		if (!current()) return dialog.requestClose();
		feedback.textContent = '';
		busy = true;
		for (const control of buttons) control.busy = true;
		try { await run(); }
		catch (error) {
			if (!isCancellationError(error) && !(error instanceof Error && error.name === 'AbortError')) feedback.textContent = toErrorMessage(error);
			// A creation, duration change or conflict may have saved newer metadata before failing.
			if (current()) link = await provider.getShareLink().catch(() => link);
		} finally {
			busy = false;
			for (const control of buttons) control.busy = false;
			if (current() && !closeAfterAction) refresh();
			else await dialog.requestClose();
		}
	}

	void loadLink();
	void source.createPreview?.(document, controller.signal).then(image => {
		if (image && !controller.signal.aborted && current()) preview.replaceChildren(image);
	}).catch(() => { /* Keep the document icon if the preview is unavailable. */ });
	try { await dialog.show(); }
	finally { controller.abort(); }
	if (connect) await commands.executeCommand(OpenSettingsCommandId, { section: ashCloudSection });
}
