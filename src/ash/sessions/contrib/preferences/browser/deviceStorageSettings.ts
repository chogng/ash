import { h } from '../../../../base/browser/dom.js';
import { Button, type IButtonOptions } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IProfileStorageService, type ProfileStorageOverview, type ProfileStorageUsage } from '../../../../platform/storage/common/profileStorageService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { SettingsPageRenderer } from '../../../../workbench/contrib/preferences/browser/settingsRenderers.js';
import type { SettingsSectionReference, SettingsTreeNode } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { archivedChatsSettingsTitle } from './archivedChatsSettings.js';
import './media/deviceStorageSettings.css';

export const storageSettingsTitle = () => localize({ bundle: 'ash.sessions', key: 'sessions.storage.deviceTitle' }, 'Device Storage');

export class DeviceStorageSettings extends SettingsPageRenderer<SettingsSectionReference> {
	readonly categoryId = 'storage';
	readonly onDidChange = Event.None;
	private readonly domNode: HTMLElement;
	private readonly total: HTMLElement;
	private readonly chart: HTMLElement;
	private readonly legend: HTMLElement;
	private readonly pathDetails: HTMLDetailsElement;
	private readonly paths: HTMLElement;
	private readonly status: HTMLElement;
	private readonly refreshButton: Button;
	private readonly cacheStatus: HTMLElement;
	private readonly clearCacheButton: Button;
	private clearingCache = false;
	private readonly lifetime = new AbortController();
	private request: Promise<ProfileStorageOverview> | undefined;
	private renderedOverview: ProfileStorageUsage | undefined;
	private visible = false;

	constructor(container: HTMLElement, openWorktrees: () => void, openArchivedChats: () => void,
		@IProfileStorageService private readonly storage: IProfileStorageService,
	) {
		super();
		const document = container.ownerDocument;
		this.domNode = h(document, 'section', { className: 'ash-sessions-storage' });
		const summary = h(document, 'div', { className: 'ash-sessions-storage-summary' });
		const header = h(document, 'div', { className: 'ash-sessions-storage-header' });
		this.total = h(document, 'span', { className: 'ash-sessions-storage-total' });
		header.append(h(document, 'div', { className: 'ash-sessions-storage-usage' },
			h(document, 'h3', { className: 'ash-sessions-storage-section-title' },
				localize({ bundle: 'ash.sessions', key: 'sessions.storage.usage' }, 'Disk space used')),
			this.total));
		this.refreshButton = this._register(new Button(header, {
			...defaultButtonStyles, presentation: 'secondary', size: 'small',
			icon: Lxicon.refresh,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.refresh' }, 'Refresh'),
			onClick: () => { void this.refresh(); },
		}));
		this.chart = h(document, 'div', { className: 'ash-sessions-storage-chart', attributes: { 'aria-hidden': 'true' } });
		this.chart.hidden = true;
		this.legend = h(document, 'ul', { className: 'ash-sessions-storage-legend' });
		this.status = h(document, 'p', { className: 'ash-sessions-storage-details', attributes: { role: 'status' } });
		summary.append(header, this.status, this.chart, this.legend);
		const management = h(document, 'ul', { className: 'ash-sessions-storage-management', attributes: { role: 'list' } });
		const addAction = (title: string, description: string, action: Pick<IButtonOptions, 'label' | 'ariaLabel' | 'onClick'>, ...details: HTMLElement[]): Button => {
			const descriptionNode = h(document, 'span', { className: 'ash-configuration-setting-description', attributes: { id: generateUuid() } }, description);
			const row = h(document, 'li', { className: 'ash-configuration-setting ash-settings-action-row' },
				h(document, 'span', { className: 'ash-configuration-setting-copy' },
					h(document, 'span', { className: 'ash-configuration-setting-title' }, title), descriptionNode, ...details));
			management.append(row);
			const button = this._register(new Button(row, { ...defaultButtonStyles, presentation: 'secondary', ...action }));
			button.element.setAttribute('aria-describedby', descriptionNode.id);
			return button;
		};
		const manage = localize('sessions.settings.manage', 'Manage');
		addAction(storageWorktreesTitle(),
			localize({ bundle: 'ash.sessions', key: 'sessions.storage.worktreesDescription' }, 'View local worktrees and clean up checkouts from archived sessions.'), {
			label: manage, ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.storage.manageWorktrees' }, 'Manage worktrees'), onClick: openWorktrees,
		});
		addAction(archivedChatsSettingsTitle(),
			localize({ bundle: 'ash.sessions', key: 'sessions.storage.archivedChatsDescription' }, 'Restore or permanently delete archived Chat and Code sessions.'), {
			label: manage, ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.storage.manageArchivedChats' }, 'Manage archived chats'), onClick: openArchivedChats,
		});
		this.cacheStatus = h(document, 'span', {
			className: 'ash-configuration-setting-description ash-sessions-storage-cache-status', attributes: { role: 'status' },
		});
		this.clearCacheButton = addAction(desktopStorageTitle(),
			localize({ bundle: 'ash.sessions', key: 'sessions.storage.clearCacheDescription' }, 'Clear Chromium’s web and code caches. Sign-ins and chats are kept.'), {
			label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.clearCache' }, 'Clear cache'),
			onClick: () => { void this.clearCache(); },
		}, this.cacheStatus);
		this.paths = h(document, 'div', { className: 'ash-sessions-storage-paths' });
		this.pathDetails = h(document, 'details', { className: 'ash-sessions-storage-disclosure' },
			storageDisclosureSummary(document, localize({ bundle: 'ash.sessions', key: 'sessions.storage.pathDetails' }, 'Storage locations')),
			this.paths);
		this.pathDetails.hidden = true;
		this.domNode.append(summary, management, this.pathDetails);
		this._register(toDisposable(() => this.lifetime.abort()));
		this._register(autorun(reader => {
			const overview = this.storage.overview.read(reader);
			if (this.visible && overview) this.renderOverview(overview);
		}));
	}

	protected override buildNodes(): readonly SettingsTreeNode<SettingsSectionReference>[] {
		return [this.retainSection({ id: 'storage', title: storageSettingsTitle(), description: '' }, this.domNode)];
	}

	override setVisible(visible: boolean): void {
		const mounted = visible && this.domNode.isConnected;
		if (mounted === this.visible) return;
		this.visible = mounted;
		if (mounted) {
			const overview = this.storage.overview.get();
			if (overview) {
				this.renderOverview(overview);
				// A saved estimate is immediately usable while the service rechecks changes made during downtime.
				void this.storage.readOverview(this.lifetime.signal).catch(() => undefined);
			} else {
				void this.refresh(false);
			}
		}
	}

	private async clearCache(): Promise<void> {
		if (this.clearingCache) return;
		this.clearingCache = true;
		this.clearCacheButton.element.setAttribute('aria-disabled', 'true');
		this.cacheStatus.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.storage.clearingCache' }, 'Clearing Chromium caches…');
		let cleared = false;
		try {
			await this.storage.clearDesktopCache();
			cleared = true;
		} catch {
			// The cache operation reports partial failures separately from the disk estimate.
		}
		if (this.isDisposed) return;
		this.clearingCache = false;
		this.clearCacheButton.element.removeAttribute('aria-disabled');
		this.cacheStatus.textContent = cleared
			? localize({ bundle: 'ash.sessions', key: 'sessions.storage.cacheCleared' }, 'Chromium caches cleared.')
			: localize({ bundle: 'ash.sessions', key: 'sessions.storage.clearCacheFailed' }, 'Could not clear all Chromium caches. Try again.');
	}

	private async refresh(force = true): Promise<void> {
		if (this.request) return;
		const request = force ? this.storage.refreshOverview() : this.storage.readOverview(this.lifetime.signal);
		this.request = request;
		this.refreshButton.element.setAttribute('aria-disabled', 'true');
		this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.storage.measuring' }, 'Measuring storage…');
		try {
			await request;
		} catch (error) {
			if (!this.isDisposed && !isCancellationError(error)) {
				this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.storage.failed' }, 'Could not measure local storage. Try refreshing.');
			}
			return;
		} finally {
			this.request = undefined;
			if (!this.isDisposed) this.refreshButton.element.removeAttribute('aria-disabled');
		}
		const overview = this.storage.overview.get();
		if (!this.isDisposed && overview) this.renderMeasurementStatus(overview);
	}

	private renderOverview(overview: ProfileStorageUsage): void {
		const previous = this.renderedOverview;
		this.renderedOverview = overview;
		if (!this.request) this.renderMeasurementStatus(overview);
		// The suggestion service also uses this snapshot. Changes to cleanup candidates or
		// volume free space alone do not change the device storage chart.
		if (previous && previous.profileRoot === overview.profileRoot && previous.worktreeRoot === overview.worktreeRoot
			&& previous.desktop?.root === overview.desktop?.root && previous.desktop?.bytes === overview.desktop?.bytes
			&& previous.worktreeBytes === overview.worktreeBytes && previous.sessionBytes === overview.sessionBytes
			&& previous.otherBytes === overview.otherBytes && previous.complete === overview.complete) return;
		const categories = [
			{ id: 'worktrees', label: storageWorktreesTitle(), bytes: overview.worktreeBytes },
			{ id: 'sessions', label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.sessions' }, 'Session data'), bytes: overview.sessionBytes },
			{ id: 'other', label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.other' }, 'Other profile data'), bytes: overview.otherBytes },
		];
		if (overview.desktop) {
			categories.push({ id: 'desktop', label: desktopStorageTitle(), bytes: overview.desktop.bytes });
		}
		const total = categories.reduce((bytes, category) => bytes + category.bytes, 0);
		const formattedTotal = formatStorageBytes(total);
		this.total.textContent = overview.complete ? formattedTotal
			: localize({ bundle: 'ash.sessions', key: 'sessions.storage.partial' }, 'At least {0}', formattedTotal);
		this.chart.replaceChildren();
		this.chart.hidden = total === 0;
		this.legend.replaceChildren();
		const document = this.domNode.ownerDocument;
		for (const { id, label, bytes } of categories) {
			if (bytes > 0) {
				const segment = h(document, 'span', { className: `ash-sessions-storage-${id}` });
				segment.style.flexGrow = String(bytes);
				this.chart.append(segment);
			}
			const item = h(document, 'li', { className: `ash-sessions-storage-${id}` });
			const marker = h(document, 'span', { className: 'ash-sessions-storage-marker', attributes: { 'aria-hidden': 'true' } });
			item.append(marker, localize({ bundle: 'ash.sessions', key: 'sessions.storage.legend' }, '{0} · {1}', label, formatStorageBytes(bytes)));
			this.legend.append(item);
		}
		const paths = [
			localize({ bundle: 'ash.sessions', key: 'sessions.storage.profileRoot' }, 'Ash profile (settings, local chat data, and caches)\n{0}', overview.profileRoot),
			localize({ bundle: 'ash.sessions', key: 'sessions.storage.worktreeRoot' }, 'Worktree directory\n{0}', overview.worktreeRoot),
		];
		if (overview.desktop) {
			paths.push(localize({ bundle: 'ash.sessions', key: 'sessions.storage.desktopRoot' }, 'Desktop app data (Chromium caches, site data, and logs)\n{0}', overview.desktop.root));
		}
		this.paths.replaceChildren(...paths.map(path => h(document, 'p', { className: 'ash-sessions-storage-details' }, path)));
		this.pathDetails.hidden = false;
	}

	private renderMeasurementStatus(overview: ProfileStorageUsage): void {
		const text = overview.complete
			? localize({ bundle: 'ash.sessions', key: 'sessions.storage.measured' }, 'Estimated file sizes. Session data includes the shared database and attachments.')
			: localize({ bundle: 'ash.sessions', key: 'sessions.storage.incomplete' }, 'Some locations could not be measured.');
		if (this.status.textContent !== text) this.status.textContent = text;
	}
}

function storageWorktreesTitle(): string {
	return localize({ bundle: 'ash.sessions', key: 'sessions.storage.worktrees' }, 'Worktrees');
}

function desktopStorageTitle(): string {
	return localize({ bundle: 'ash.sessions', key: 'sessions.storage.desktop' }, 'Desktop app data');
}

function storageDisclosureSummary(document: Document, label: string): HTMLElement {
	const summary = h(document, 'summary');
	appendIcon(Lxicon.chevronRight, summary);
	appendIcon(Lxicon.chevronDown, summary);
	summary.append(label);
	return summary;
}

function formatStorageBytes(bytes: number): string {
	const unit = bytes >= 10 ** 9 ? 'gigabyte' : bytes >= 10 ** 6 ? 'megabyte' : bytes >= 10 ** 3 ? 'kilobyte' : 'byte';
	const divisor = { gigabyte: 10 ** 9, megabyte: 10 ** 6, kilobyte: 10 ** 3, byte: 1 }[unit];
	return new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 }).format(bytes / divisor);
}
