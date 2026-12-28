import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { observeIntersection } from '../../../../base/browser/observer.js';
import type { ActionViewItemProvider } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { appendIcon, getWindowIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Action } from '../../../../base/common/actions.js';
import { cancelOnDispose, type CancellationToken } from '../../../../base/common/cancellation.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';

import type { AshVerification } from './extensionReleaseFacts.js';
import { renderResourceIcon } from './resourceIcon.js';
import './media/customizationListWidget.css';

interface CustomizationListItem {
	readonly id: string;
	readonly icon: Icon;
	readonly loadIcon?: () => Promise<string | undefined>;
	readonly name: string;
	readonly description: string;
	readonly metadata?: string;
	readonly verified?: AshVerification;
	readonly open: () => void;
	readonly action?: {
		readonly id: string;
		readonly label: string;
		readonly icon: Icon;
		readonly actionViewItemProvider?: ActionViewItemProvider;
		run(token: CancellationToken): Promise<void>;
	};
}

interface RenderedItem {
	item: CustomizationListItem;
	readonly article: HTMLElement;
	readonly resources: DisposableStore;
	readonly main: HTMLButtonElement;
	readonly actionBar?: WorkbenchToolBar;
	readonly updateLabels: () => void;
}

// Discovery IDs include the release version. Its artwork and publisher belong to
// that release, but handlers must always resolve against the latest installation.
function samePresentation(a: CustomizationListItem, b: CustomizationListItem): boolean {
	return a.name === b.name && a.description === b.description && a.metadata === b.metadata
		&& a.icon.id === b.icon.id && !!a.loadIcon === !!b.loadIcon
		&& (a.verified === b.verified || (typeof a.verified === 'function' && typeof b.verified === 'function'))
		&& a.action?.id === b.action?.id && a.action?.icon.id === b.action?.icon.id
		&& a.action?.actionViewItemProvider === b.action?.actionViewItemProvider;
}

/** One presentation for installed resources, discovery results and plugin-owned skills. */
export class CustomizationListWidget extends Disposable {
	private readonly grid: HTMLElement;
	private rows: RenderedItem[] = [];

	constructor(parent: HTMLElement, private readonly contextMenus: IContextMenuProvider) {
		super();
		this.grid = h(parent.ownerDocument, 'div', { className: 'ash-customize-grid' });
		parent.append(this.grid);
		this._register(addDisposableListener(this.grid, 'keydown', event => this.navigate(event)));
		this._register(onDidChangeLanguage(() => {
			for (const row of this.rows) row.updateLabels();
		}));
		this._register(toDisposable(() => {
			for (const row of this.rows) row.resources.dispose();
			this.grid.remove();
		}));
	}

	get focusedId(): string | undefined {
		const active = this.grid.ownerDocument.activeElement;
		return this.grid.contains(active) ? active?.closest<HTMLElement>('[data-resource-id]')?.dataset.resourceId : undefined;
	}

	focus(id?: string): boolean {
		const row = id === undefined ? this.rows[0] : this.rows.find(row => row.item.id === id);
		row?.main.focus({ preventScroll: id !== undefined });
		return !!row;
	}

	showSkeleton() {
		const doc = this.grid.ownerDocument;
		const rows = Array.from({ length: 8 }, () => h(doc, 'div', {
			className: 'ash-customize-item ash-customize-skeleton',
			attributes: { 'aria-hidden': 'true' },
		},
			h(doc, 'span', { className: 'ash-customize-skeleton-icon' }),
			h(doc, 'span', { className: 'ash-customize-row-text' }, h(doc, 'span'), h(doc, 'span')),
			h(doc, 'span', { className: 'ash-customize-skeleton-action' }),
		));
		this.grid.append(...rows);
		return toDisposable(() => rows.forEach(row => row.remove()));
	}

	setItems(items: readonly CustomizationListItem[], reuseReleases = false): void {
		const focused = this.focusedId;
		const previous = new Map(this.rows.map(row => [row.item.id, row]));
		this.rows = items.map(item => {
			const row = previous.get(item.id);
			if (!reuseReleases || !row || !samePresentation(row.item, item)) return this.renderItem(item);
			previous.delete(item.id);
			const labelChanged = row.item.action?.label !== item.action?.label;
			row.item = item;
			if (labelChanged) row.updateLabels();
			return row;
		});
		for (const row of previous.values()) {
			row.resources.dispose();
			row.article.remove();
		}
		let next = this.grid.firstElementChild;
		for (const row of this.rows) {
			if (row.article === next) next = next.nextElementSibling;
			else this.grid.insertBefore(row.article, next);
		}
		if (focused !== undefined && !this.focusedId) this.focus(focused);
	}

	private renderItem(item: CustomizationListItem): RenderedItem {
		const resources = new DisposableStore();
		const token = cancelOnDispose(resources);
		const doc = this.grid.ownerDocument;
		const article = h(doc, 'article', { className: 'ash-customize-item ash-action-row' });
		article.dataset.resourceId = item.id;
		const main = resources.add(new Button(article, {
			...defaultButtonStyles, label: '', ariaLabel: item.name, onClick: () => row.item.open(),
		})).element;
		main.classList.add('ash-customize-row');
		const description = [item.description, item.metadata].filter(Boolean).join(' · ');
		if (description) { main.setAttribute('aria-description', description); }
		let fallback = item.icon;
		if (fallback.id === Lxicon.extensions.id) fallback = getWindowIcon(main.ownerDocument, fallback, Lxicon.extensionsLarge);
		else if (fallback.id === Lxicon.skill.id) fallback = getWindowIcon(main.ownerDocument, fallback, Lxicon.skillLarge);
		void renderResourceIcon(main, {
			presentation: 'customize', fallback, source: item.loadIcon,
			isCurrent: () => !token.isCancellationRequested,
		});
		const content = h(doc, 'span', { className: 'ash-customize-row-text' });
		main.append(content);
		const line = (parent: HTMLElement, className: string, value: string) => {
			const element = h(doc, 'span', { className }, value);
			parent.append(element);
			resources.add(getHoverDelegate().setupDelayedHover(element, () => ({
				content: element.scrollWidth > element.clientWidth ? value : '',
			}), { appearance: { compact: true } }));
		};
		const title = h(doc, 'span', { className: 'ash-customize-row-title' });
		content.append(title);
		line(title, 'ash-customize-row-name', item.name);
		let updateHint: (() => void) | undefined;
		const showVerified = () => {
			const hint = () => localize({ bundle: 'ash.extensions', key: 'verifiedPublisherHint' }, 'This badge confirms that Ash is the publisher.');
			const badge = appendIcon(Lxicon.verified, title);
			badge.classList.add('ash-customize-row-verified');
			resources.add(getHoverDelegate().setupDelayedHover(badge, () => ({ content: hint() }), { appearance: { compact: true } }));
			updateHint = () => main.setAttribute('aria-description', [description, hint()].filter(Boolean).join(' · '));
			updateHint();
		};
		const verification = item.verified;
		if (verification === true) {
			showVerified();
		} else if (verification) {
			const observer = resources.add(observeIntersection(main, entry => {
				if (!entry.isIntersecting || token.isCancellationRequested) { return; }
				observer.dispose();
				void verification().then(verified => {
					if (verified && !token.isCancellationRequested) { showVerified(); }
				}, () => { /* An unavailable release has no verified attribution. */ });
			}));
		}
		if (item.description) { line(content, 'ash-customize-row-description', item.description); }
		if (item.metadata) { line(main, 'ash-customize-row-metadata', item.metadata); }
		const command = item.action;
		const toolbar = resources.add(new WorkbenchToolBar(article, this.contextMenus, {
			ariaLabel: item.name,
			presentation: 'inline-action',
			actionViewItemProvider: command?.actionViewItemProvider,
		}));
		toolbar.element.classList.add('ash-customize-row-actions');
		const row: RenderedItem = {
			item, article, resources, main, actionBar: command ? toolbar : undefined,
			updateLabels: () => {
				const label = row.item.action?.label ?? localize({ bundle: 'ash.extensions', key: 'resourceDetails' }, 'Details for {0}', row.item.name);
				action.label = label;
				action.tooltip = label;
				updateHint?.();
			},
		};
		const action: Action = resources.add(new Action(command?.id ?? 'customize.resourceDetails', '', '', true, async () => {
			if (!row.item.action) {
				main.focus({ preventScroll: true });
				row.item.open();
				return;
			}
			const restoreFocus = article.contains(doc.activeElement);
			action.enabled = false;
			try {
				await row.item.action.run(token);
			} finally {
				if (!token.isCancellationRequested) action.enabled = true;
				// Installation may have replaced the action with the row's details shortcut.
				if (restoreFocus && this.grid.isConnected && doc.activeElement === doc.body) {
					const current = this.rows.find(row => row.item.id === item.id);
					if (current?.actionBar) current.actionBar.focus();
					else current?.main.focus({ preventScroll: true });
				}
			}
		}));
		action.icon = command?.icon ?? Lxicon.arrowRight;
		row.updateLabels();
		// The row already opens details with Enter. Keep just one tab stop for this action.
		if (!command) toolbar.setFocusable(false);
		toolbar.setActions([action]);
		return row;
	}

	private navigate(event: KeyboardEvent): void {
		const index = this.rows.findIndex(row => row.main === event.target);
		if (index < 0) return;
		let next: number;
		switch (event.key) {
			case 'ArrowDown':
			case 'ArrowUp': {
				const [first, second] = this.rows;
				const columns = first && second && first.main.getBoundingClientRect().top === second.main.getBoundingClientRect().top ? 2 : 1;
				next = index + (event.key === 'ArrowDown' ? columns : -columns);
				break;
			}
			case 'ArrowRight': next = index + 1; break;
			case 'ArrowLeft': next = index - 1; break;
			case 'Home': next = 0; break;
			case 'End': next = this.rows.length - 1; break;
			default: return;
		}
		event.preventDefault();
		this.rows[Math.max(0, Math.min(this.rows.length - 1, next))]?.main.focus();
	}
}
