import { getActiveDocument } from '../../../../base/browser/dom.js';
import { pickFiles } from '../../../../base/browser/fileAccess.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CloudSettingsSectionId } from '../../../../platform/cloud/common/cloud.js';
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
import { type ICloudManagement, ICloudService, type ICloudSite } from '../../../services/cloud/browser/cloud.js';
import { cloudCommands } from './cloud.js';
import { checkUploadSize, collectSiteFiles, siteName } from './cloudUploads.js';

class CloudActions {
	constructor(
		@ICloudService private readonly cloud: ICloudService,
		@IQuickInputService private readonly input: IQuickInputService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IOpenerService private readonly opener: IOpenerService,
		@ICommandService private readonly commands: ICommandService,
		@IProgressService private readonly progress: IProgressService,
		@IInstantiationService private readonly services: IInstantiationService,
	) { }

	async run(area: 'sites' | 'files' | 'links'): Promise<void> {
		try {
			const client = await this.cloud.getManagement();
			if (!client || area === 'sites' && this.cloud.personal || area === 'links' && !this.cloud.personal) {
				await this.commands.executeCommand(OpenSettingsCommandId, { section: CloudSettingsSectionId });
				return;
			}
			if (area === 'sites') await this.sites(client);
			else if (area === 'links') await this.links(client);
			else await this.files(client);
		} catch (error) { this.notifications.error(toErrorMessage(error)); }
	}

	private async confirm(message: string, detail: string, primaryButton: string): Promise<boolean> {
		return (await this.dialogs.confirm({ custom: true, message, detail, primaryButton })).confirmed;
	}

	private async copy(link: string): Promise<void> {
		await this.clipboard.writeText(link);
		this.notifications.info(localize('sessions.cloud.copied', 'Link copied to the clipboard.'));
	}

	private async links(client: ICloudManagement): Promise<void> {
		const shares = await client.listShares();
		if (!shares.length) {
			this.notifications.info(localize('sessions.cloud.noLinks', 'No active shared links in this account.'));
			return;
		}
		const selection = await this.input.pick(shares.map(share => ({
			label: share.title || share.id, description: share.url, share,
		})), { title: localize('sessions.cloud.links', 'Shared links'), placeHolder: this.cloud.email });
		if (!selection) return;
		const { share } = selection;
		const action = await this.input.pick([
			{ id: 'copy', label: localize('sessions.share.copyLink', 'Copy link') },
			{ id: 'revoke', label: localize('sessions.cloud.revokeShare', 'Revoke shared link') },
		], { title: selection.label, placeHolder: share.url });
		if (action?.id === 'copy') return this.copy(share.url);
		if (action?.id === 'revoke' && await this.confirm(action.label, share.url, action.label)) {
			await client.revokeShare(share.id);
			this.notifications.info(localize('sessions.cloud.revoked', 'Shared link revoked.'));
		}
	}

	private async sites(client: ICloudManagement): Promise<void> {
		const { origin } = client;
		const sites = await client.listSites();
		const offline = localize('sessions.cloud.offline', 'Unpublished');
		const selected = await this.input.pick([
			{ label: localize('sessions.cloud.publishNew', 'Publish a new site…'), site: undefined },
			...sites.map(site => ({ label: site.name, description: site.active ? site.url : offline, site })),
		], { title: 'Ash Cloud · Sites', placeHolder: origin });
		if (!selected) return;
		const site = selected.site;
		if (!site) return this.publish(client);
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
		if (action.id === 'update') return this.publish(client, site);
		if (action.id === 'open') {
			await this.opener.open(URI.parse(site.url), { openExternal: true });
			return;
		}
		if (action.id === 'copy') return this.copy(site.url);
		let rollback: number | undefined;
		let detail = site.name + ' · ' + origin;
		if (action.id === 'rollback') {
			const version = await this.input.pick(site.versions.map(v => ({
				label: 'v' + v.version, description: new Date(v.createdAt).toLocaleString(), version: v.version,
			})), { title: site.name });
			if (!version) return;
			rollback = version.version;
			detail += ' · ' + version.label;
		}
		if (!await this.confirm(action.label, detail, action.label)) return;
		if (rollback !== undefined) await client.rollbackSite(site.name, rollback);
		else if (action.id === 'unpublish') await client.unpublishSite(site.name);
		else if (action.id === 'delete') await client.deleteSite(site.name);
		else return;
		this.notifications.info(localize('sessions.cloud.updated', 'Updated {0} on Ash Cloud.', site.name));
	}

	private async publish(client: ICloudManagement, site?: ICloudSite): Promise<void> {
		const { origin } = client;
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
		const included = collectSiteFiles(files, mode.folder);
		if (!await this.confirm(localize('sessions.cloud.publishTo', 'Publish {0} to {1}?', name, origin),
			localize('sessions.cloud.publishDetail', 'Anyone on this network can read these {0} files. Check for sensitive content. Hidden files and node_modules are excluded.', included.size),
			localize('sessions.cloud.publish', 'Publish'))) return;
		const url = await this.progress.withProgress({
			location: ProgressLocation.Notification, title: localize('sessions.cloud.publishing', 'Publishing {0}…', name),
		}, () => client.publishSite(name, included, mode.spa, site?.active ?? 0));
		await this.copy(url);
	}

	private async files(client: ICloudManagement): Promise<void> {
		const { origin } = client;
		const files = await client.listFiles();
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
			checkUploadSize(picked);
			if (!await this.confirm(upload, picked[0].name + ' · ' + origin, localize('sessions.cloud.uploadNow', 'Upload'))) return;
			await this.progress.withProgress({ location: ProgressLocation.Notification, title: upload },
				() => client.uploadFile(picked[0]));
			this.notifications.info(localize('sessions.cloud.uploaded', 'Uploaded {0} privately. Use Files to create a download link.', picked[0].name));
			return;
		}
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
			const blob = await client.downloadFile(file.id);
			await this.services.invokeFunction(saveResourceAs, blob, file.name.replace(/[\\/]/gu, '_'), getActiveDocument());
		} else if (action.id === 'copy' && file.url) {
			await this.copy(file.url);
		} else if (action.id === 'link') {
			const duration = await this.input.pick([
				{ label: localize('sessions.share.hour', '1 hour'), seconds: 3600 },
				{ label: localize('sessions.share.day', '24 hours'), seconds: 86400 },
				{ label: localize('sessions.share.week', '7 days'), seconds: 604800 },
				{ label: localize('sessions.share.noExpiration', 'No expiration'), seconds: 0 },
			], { title: this.cloud.personal ? localize('sessions.cloud.publicLink', 'Anyone with this link can download the file') : localize('sessions.cloud.linkAccess', 'Anyone on this network with the link can download the file') });
			if (!duration) return;
			await this.copy(await client.createFileLink(file.id, duration.seconds));
		} else if (await this.confirm(action.label, file.name + ' · ' + origin, action.label)) {
			if (action.id === 'revoke') await client.revokeFileLink(file.id);
			else if (action.id === 'delete') await client.deleteFile(file.id);
			else return;
			this.notifications.info(localize('sessions.cloud.updated', 'Updated {0} on Ash Cloud.', file.name));
		}
	}
}

export function registerCloudActions(): void {
	for (const area of ['sites', 'files', 'links'] as const) {
		registerAction2(class extends Action2 {
			constructor() {
				super({
					id: cloudCommands[area], f1: true,
					title: area === 'links' ? localize2('sessions.cloud.linksCommand', 'Ash Cloud: Manage Shared Links') : area === 'sites' ? localize2('sessions.cloud.sitesCommand', 'Ash Cloud: Manage Sites') : localize2('sessions.cloud.filesCommand', 'Ash Cloud: Manage Files'),
				});
			}
			override run(accessor: ServicesAccessor) {
				return accessor.get(IInstantiationService).createInstance(CloudActions).run(area);
			}
		});
	}
}
