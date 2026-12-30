import { getActiveDocument } from '../../../../base/browser/dom.js';
import { pickFiles } from '../../../../base/browser/fileAccess.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ashCloudSection } from '../../../../platform/ashCloud/common/ashCloud.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { saveResourceAs } from '../../../../workbench/browser/download.js';
import { OpenSettingsCommandId } from '../../../../workbench/contrib/preferences/common/preferences.js';
import { type AshCloudService, IAshCloudService } from './ashCloudService.js';

interface Site {
	name: string;
	url: string;
	active: number | null;
	versions: { version: number; createdAt: number; files: number; }[];
}

interface CloudFile {
	id: string;
	name: string;
	bytes: number;
	url: string | null;
	expiresAt: number | null;
}

const siteName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const maxUpload = 64 * 1024 * 1024;

function checkSize(files: readonly File[]) {
	if (files.length > 2048 || files.reduce((sum, file) => sum + file.size, 0) > maxUpload) {
		throw new Error(localize('sessions.cloud.size', 'Choose up to 2,048 files totaling at most 64 MiB.'));
	}
}

function checkedLink(origin: string, href: string, site: boolean): string {
	const url = new URL(href);
	const server = new URL(origin);
	if (!url.username && !url.password && !url.hash && !url.search && url.protocol === server.protocol && url.hostname === server.hostname
		&& (site ? url.pathname === '/' && !!url.port : url.origin === origin && /^\/f\/[a-f0-9]{32}$/u.test(url.pathname))) return url.href;
	throw new Error(localize('sessions.cloud.invalidLink', 'The server returned an unexpected link.'));
}

class CloudActions {
	constructor(
		@IAshCloudService private readonly cloud: AshCloudService,
		@IQuickInputService private readonly input: IQuickInputService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IOpenerService private readonly opener: IOpenerService,
		@ICommandService private readonly commands: ICommandService,
		@IProgressService private readonly progress: IProgressService,
		@IInstantiationService private readonly services: IInstantiationService,
	) { }

	async run(area: 'sites' | 'files'): Promise<void> {
		try {
			const origin = this.cloud.origin;
			if (!origin || !await this.cloud.check(origin)) {
				await this.commands.executeCommand(OpenSettingsCommandId, { section: ashCloudSection });
				return;
			}
			if (area === 'sites') await this.sites(origin);
			else await this.files(origin);
		} catch (error) { this.notifications.error(toErrorMessage(error)); }
	}

	private async confirm(message: string, detail: string, primaryButton: string): Promise<boolean> {
		return (await this.dialogs.confirm({ custom: true, message, detail, primaryButton })).confirmed;
	}

	private async copy(link: string): Promise<void> {
		await this.clipboard.writeText(link);
		this.notifications.info(localize('sessions.cloud.copied', 'Link copied to the clipboard.'));
	}

	private async sites(origin: string): Promise<void> {
		const sites: Site[] = await (await this.cloud.admin(origin, '/sites')).json();
		const offline = localize('sessions.cloud.offline', 'Unpublished');
		const selected = await this.input.pick([
			{ label: localize('sessions.cloud.publishNew', 'Publish a new site…'), site: undefined },
			...sites.map(site => ({ label: site.name, description: site.active ? site.url : offline, site })),
		], { title: 'Ash Cloud · Sites', placeHolder: origin });
		if (!selected) return;
		const site = selected.site;
		if (!site) return this.publish(origin);
		if (!siteName.test(site.name)) throw new Error(offline);
		const path = '/sites/' + site.name;
		const action = await this.input.pick([
			{ id: 'update', label: localize('sessions.cloud.update', 'Publish a new version…') },
			...site.active ? [
				{ id: 'open', label: localize('sessions.cloud.open', 'Open site') },
				{ id: 'copy', label: localize('sessions.share.copyLink', 'Copy link') },
				{ id: 'unpublish', label: localize('sessions.cloud.unpublish', 'Unpublish') },
			] : [],
			{ id: 'rollback', label: localize('sessions.cloud.rollback', 'Publish a saved version…') },
			{ id: 'delete', label: localize('sessions.cloud.deleteSite', 'Delete site and all versions') },
		], { title: site.name, placeHolder: site.active ? site.url : offline });
		if (!action) return;
		if (action.id === 'update') return this.publish(origin, site);
		if (action.id === 'open') {
			await this.opener.open(URI.parse(checkedLink(origin, site.url, true)), { openExternal: true });
			return;
		}
		if (action.id === 'copy') return this.copy(checkedLink(origin, site.url, true));
		let target = path;
		let detail = site.name + ' · ' + origin;
		if (action.id === 'rollback') {
			const version = await this.input.pick(site.versions.map(v => ({
				label: 'v' + v.version, description: new Date(v.createdAt).toLocaleString(), version: v.version,
			})), { title: site.name });
			if (!version || !Number.isSafeInteger(version.version)) return;
			target += '/rollback/' + version.version;
			detail += ' · ' + version.label;
		} else if (action.id === 'unpublish') target += '/unpublish';
		if (!await this.confirm(action.label, detail, action.label)) return;
		await this.cloud.admin(origin, target, action.id === 'delete' ? 'DELETE' : 'POST');
		this.notifications.info(localize('sessions.cloud.updated', 'Updated {0} on Ash Cloud.', site.name));
	}

	private async publish(origin: string, site?: Site): Promise<void> {
		const name = site?.name ?? await this.input.input({
			title: localize('sessions.cloud.name', 'Site name'),
			validateInput: async value => siteName.test(value) ? undefined : localize('sessions.cloud.nameFormat', 'Use 1–63 lowercase letters, numbers or internal hyphens.'),
		});
		if (!name || !siteName.test(name)) return;
		const mode = await this.input.pick([
			{ label: localize('sessions.cloud.dist', 'Static site folder with index.html'), folder: true, spa: false },
			{ label: localize('sessions.cloud.spa', 'Single-page app folder with index.html fallback'), folder: true, spa: true },
			{ label: localize('sessions.cloud.html', 'One HTML file'), folder: false, spa: false },
		], { title: name, placeHolder: origin });
		if (!mode) return;
		const files = await pickFiles({ ownerDocument: getActiveDocument(), directory: mode.folder, accept: mode.folder ? undefined : ['.html', '.htm'] });
		if (!files?.length) return;
		const body = new FormData();
		const included: File[] = [];
		for (const file of files) {
			const path = mode.folder ? file.webkitRelativePath.split('/').slice(1).join('/') : 'index.html';
			if (path.split('/').some(part => !part || part.startsWith('.') || part === 'node_modules')) continue;
			if (/[\\":?#\x00-\x1f]/u.test(path) || body.has(path)) throw new Error(localize('sessions.cloud.invalidPath', 'Unsupported site path: {0}', path));
			included.push(file);
			body.append(path, file);
		}
		checkSize(included);
		const index = body.get('index.html');
		if (!(index instanceof File) || !index.size) throw new Error(localize('sessions.cloud.noIndex', 'Select a folder with a nonempty index.html at its root.'));
		if (!await this.confirm(localize('sessions.cloud.publishTo', 'Publish {0} to {1}?', name, origin),
			localize('sessions.cloud.publishDetail', 'Anyone on this network can read these {0} files. Check for sensitive content. Hidden files and node_modules are excluded.', included.length),
			localize('sessions.cloud.publish', 'Publish'))) return;
		const response = await this.progress.withProgress({
			location: ProgressLocation.Notification, title: localize('sessions.cloud.publishing', 'Publishing {0}…', name),
		}, () => this.cloud.admin(origin, '/sites/' + name + '?spa=' + mode.spa, 'PUT', body, site?.active ?? 0));
		const result: Site = await response.json();
		await this.copy(checkedLink(origin, result.url, true));
	}

	private async files(origin: string): Promise<void> {
		const files: CloudFile[] = await (await this.cloud.admin(origin, '/files')).json();
		const upload = localize('sessions.cloud.upload', 'Upload a private file…');
		const selected = await this.input.pick([
			{ label: upload, file: undefined },
			...files.map(file => ({
				label: file.name, file, description: file.bytes.toLocaleString() + ' B · ' + (file.url
					? file.expiresAt ? new Date(file.expiresAt).toLocaleString() : localize('sessions.share.noExpiration', 'No expiration')
					: localize('sessions.cloud.filePrivate', 'Private')),
			})),
		], { title: 'Ash Cloud · Files', placeHolder: origin });
		if (!selected) return;
		const file = selected.file;
		if (!file) {
			const picked = await pickFiles({ ownerDocument: getActiveDocument() });
			if (!picked?.length) return;
			checkSize(picked);
			if (!await this.confirm(upload, picked[0].name + ' · ' + origin, localize('sessions.cloud.uploadNow', 'Upload'))) return;
			const body = new FormData();
			body.append('file', picked[0]);
			await this.progress.withProgress({ location: ProgressLocation.Notification, title: upload },
				() => this.cloud.admin(origin, '/files', 'POST', body));
			this.notifications.info(localize('sessions.cloud.uploaded', 'Uploaded {0} privately. Use Files to create a download link.', picked[0].name));
			return;
		}
		if (!/^[a-f0-9-]{36}$/u.test(file.id)) throw new Error(localize('sessions.cloud.invalidLink', 'The server returned an unexpected link.'));
		const path = '/files/' + file.id;
		const action = await this.input.pick([
			{ id: 'download', label: localize('sessions.cloud.download', 'Download file') },
			...file.url ? [
				{ id: 'copy', label: localize('sessions.share.copyLink', 'Copy link') },
				{ id: 'revoke', label: localize('sessions.cloud.revoke', 'Revoke download link') },
			] : [{ id: 'link', label: localize('sessions.cloud.link', 'Create and copy download link…') }],
			{ id: 'delete', label: localize('sessions.cloud.deleteFile', 'Delete file') },
		], { title: file.name, placeHolder: origin });
		if (!action) return;
		if (action.id === 'download') {
			const blob = await (await this.cloud.admin(origin, path)).blob();
			await this.services.invokeFunction(saveResourceAs, blob, file.name.replace(/[\\/]/gu, '_'), getActiveDocument());
		} else if (action.id === 'copy' && file.url) {
			await this.copy(checkedLink(origin, file.url, false));
		} else if (action.id === 'link') {
			const duration = await this.input.pick([
				{ label: localize('sessions.share.hour', '1 hour'), seconds: 3600 },
				{ label: localize('sessions.share.day', '24 hours'), seconds: 86400 },
				{ label: localize('sessions.share.week', '7 days'), seconds: 604800 },
				{ label: localize('sessions.share.noExpiration', 'No expiration'), seconds: 0 },
			], { title: localize('sessions.cloud.linkAccess', 'Anyone on this network with the link can download the file') });
			if (!duration) return;
			const result = await (await this.cloud.admin(origin, path + '/link?ttl=' + duration.seconds, 'POST')).json();
			await this.copy(checkedLink(origin, result.url, false));
		} else if (await this.confirm(action.label, file.name + ' · ' + origin, action.label)) {
			await this.cloud.admin(origin, path + (action.id === 'revoke' ? '/link' : ''), 'DELETE');
			this.notifications.info(localize('sessions.cloud.updated', 'Updated {0} on Ash Cloud.', file.name));
		}
	}
}

export const cloudCommands = { sites: 'ashCloud.sites', files: 'ashCloud.files' };

export function registerAshCloudActions(): void {
	for (const area of ['sites', 'files'] as const) {
		registerAction2(class extends Action2 {
			constructor() {
				super({
					id: cloudCommands[area], f1: true,
					title: area === 'sites' ? localize2('sessions.cloud.sitesCommand', 'Ash Cloud: Manage Sites') : localize2('sessions.cloud.filesCommand', 'Ash Cloud: Manage Files'),
				});
			}
			override run(accessor: ServicesAccessor) {
				return accessor.get(IInstantiationService).createInstance(CloudActions).run(area);
			}
		});
	}
}
