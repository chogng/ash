import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { observeIntersection } from '../../../../base/browser/observer.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Action } from '../../../../base/common/actions.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';

import type { AshVerification } from './extensionReleaseFacts.js';
import { setRegistryIcon } from './registryIcon.js';
import './media/customizationListWidget.css';

interface CustomizationListItem {
	readonly id: string;
	readonly icon: Icon;
	readonly loadIcon?: () => Promise<string | undefined>;
	readonly name: string;
	readonly description: string;
	readonly showDescriptionHover?: boolean;
	readonly metadata?: string;
	readonly verified?: AshVerification;
	readonly open: () => void;
	readonly action?: {
		readonly primary?: boolean;
		readonly id: string;
		readonly label: string;
		readonly icon: Icon;
		run(token: CancellationToken): Promise<void>;
	};
}

export function appendResourceIcon(container: HTMLElement, icon: Icon): HTMLElement {
	const fallback = appendIcon(icon, container);
	fallback.classList.add('ash-customize-resource-icon');
	return fallback;
}

interface RenderedItem {
	readonly id: string;
	readonly main: HTMLButtonElement;
	readonly actionBar?: WorkbenchToolBar;
}

/** One presentation for installed resources, discovery results and plugin-owned skills. */
export class CustomizationListWidget extends Disposable {
	private readonly grid: HTMLElement;
	private readonly resources = this._register(new DisposableStore());
	private rows: RenderedItem[] = [];

	constructor(parent: HTMLElement, private readonly contextMenus: IContextMenuProvider) {
		super();
		this.grid = h(parent.ownerDocument, 'div', { className: 'ash-customize-grid' });
		parent.append(this.grid);
		this._register(addDisposableListener(this.grid, 'keydown', event => this.navigate(event)));
		this._register(toDisposable(() => this.grid.remove()));
	}

	get focusedId(): string | undefined {
		const active = this.grid.ownerDocument.activeElement;
		return this.grid.contains(active) ? active?.closest<HTMLElement>('[data-resource-id]')?.dataset.resourceId : undefined;
	}

	focus(id?: string): boolean {
		const row = id === undefined ? this.rows[0] : this.rows.find(row => row.id === id);
		row?.main.focus({ preventScroll: id !== undefined });
		return !!row;
	}

	setItems(items: readonly CustomizationListItem[]): void {
		const focused = this.focusedId;
		this.resources.clear();
		this.grid.replaceChildren();
		const source = new CancellationTokenSource();
		this.resources.add(toDisposable(() => source.dispose(true)));
		this.rows = items.map(item => this.renderItem(item, source.token));
		if (focused !== undefined) this.focus(focused);
	}

	private renderItem(item: CustomizationListItem, token: CancellationToken): RenderedItem {
		const resources = this.resources;
		const doc = this.grid.ownerDocument;
		const article = h(doc, 'article', { className: 'ash-customize-item ash-action-row' });
		article.dataset.resourceId = item.id;
		this.grid.append(article);
		const main = resources.add(new Button(article, {
			...defaultButtonStyles, label: '', ariaLabel: item.name, onClick: item.open,
		})).element;
		main.classList.add('ash-customize-row');
		const description = [item.description, item.metadata].filter(Boolean).join(' · ');
		if (description) { main.setAttribute('aria-description', description); }
		const fallback = appendResourceIcon(main, item.icon);
		void item.loadIcon?.().then(src => {
			if (!src || token.isCancellationRequested) { return; }
			const image = h(doc, 'img', { className: 'ash-customize-resource-icon' });
			image.alt = ''; image.draggable = false;
			resources.add(addDisposableListener(image, 'load', () => fallback.replaceWith(image)));
			setRegistryIcon(image, src);
		});
		const content = h(doc, 'span', { className: 'ash-customize-row-text' });
		main.append(content);
		const line = (parent: HTMLElement, className: string, value: string, showHover = true) => {
			const element = h(doc, 'span', { className }, value);
			parent.append(element);
			if (!showHover) { return; }
			resources.add(getHoverDelegate().setupDelayedHover(element, () => ({
				content: element.scrollWidth > element.clientWidth ? value : '',
			}), { appearance: { compact: true } }));
		};
		const title = h(doc, 'span', { className: 'ash-customize-row-title' });
		content.append(title);
		line(title, 'ash-customize-row-name', item.name);
		const showVerified = () => {
			const hint = localize({ bundle: 'ash.extensions', key: 'verifiedPublisherHint' }, 'This badge confirms that Ash is the publisher.');
			const badge = appendIcon(Lxicon.verified, title);
			badge.classList.add('ash-customize-row-verified');
			resources.add(getHoverDelegate().setupDelayedHover(badge, { content: hint }));
			main.setAttribute('aria-description', [description, hint].filter(Boolean).join(' · '));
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
		if (item.description) { line(content, 'ash-customize-row-description', item.description, item.showDescriptionHover); }
		if (item.metadata) { line(main, 'ash-customize-row-metadata', item.metadata); }
		const command = item.action;
		const toolbar = resources.add(new WorkbenchToolBar(article, this.contextMenus, {
			ariaLabel: item.name,
			presentation: command && !command.primary ? 'inline-action' : 'default',
		}));
		toolbar.element.classList.add('ash-customize-row-actions');
		if (command) {
			const action: Action = resources.add(new Action(command.id, command.label, '', true, async () => {
				const restoreFocus = article.contains(doc.activeElement);
				action.enabled = false;
				try {
					await command.run(token);
				} finally {
					if (!token.isCancellationRequested) action.enabled = true;
					// Installation may have replaced the action with the row's details shortcut.
					if (restoreFocus && this.grid.isConnected && doc.activeElement === doc.body) {
						const current = this.rows.find(row => row.id === item.id);
						if (current?.actionBar) current.actionBar.focus();
						else current?.main.focus({ preventScroll: true });
					}
				}
			}));
			action.icon = command.icon;
			action.tooltip = command.label;
			toolbar.setActions([action]);
			return { id: item.id, main, actionBar: toolbar };
		}
		const label = localize({ bundle: 'ash.extensions', key: 'resourceDetails' }, 'Details for {0}', item.name);
		// The row already opens details with Enter. Keep just one tab stop for this action.
		toolbar.setFocusable(false);
		toolbar.setActions([{
			id: 'customize.resourceDetails', label, tooltip: label, icon: Lxicon.arrowRight, enabled: true,
			run: () => {
				main.focus({ preventScroll: true });
				item.open();
			},
		}]);
		return { id: item.id, main };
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
