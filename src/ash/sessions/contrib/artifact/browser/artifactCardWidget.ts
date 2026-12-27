import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { observeIntersection } from '../../../../base/browser/observer.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { IdGenerator } from '../../../../base/common/idGenerator.js';
import { Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorunWithStore } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { SubmenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { appendArtifactIcon } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { ArtifactCardActions } from './artifactCardActions.js';
import { artifactCardId, type ArtifactCatalog } from './artifactCatalog.js';
import { artifactDate } from './artifactCatalogFilter.js';
import { folderSearchViewItem } from './artifactFolders.js';
import type { ArtifactCard } from './artifactWorkspaceRegistry.js';
import './artifactCardWidget.css';

const detailIds = new IdGenerator('ash-artifact-card-detail-');

interface CardPreview {
	readonly content: Element;
	readonly version: string | number | undefined;
}

export interface ArtifactCardWidgetOptions {
	readonly onOpen: () => void;
	readonly actions?: ArtifactCardActions;
	readonly showFolder?: boolean;
	readonly catalog?: Pick<ArtifactCatalog, 'getPreview'>;
	/** A grid can share one observer and keep the mounted preview across reordering. */
	readonly observe?: (cover: Element, onVisibility: (visible: boolean) => void) => IDisposable;
	readonly preview?: CardPreview;
}

/**
 * One catalog entry. Hosts can apply .list-view or .compact to the container
 * and share a date refresh timer across cards.
 */
export class ArtifactCardWidget extends Disposable {
	readonly element: HTMLElement;
	readonly id: string;
	private readonly button: Button;
	private readonly date: HTMLTimeElement;
	private menu?: SubmenuEntryActionViewItem;
	private readonly coverPreview?: ArtifactCardPreview;
	private readonly showFolder: boolean;

	constructor(
		parent: HTMLElement,
		readonly card: ArtifactCard,
		options: ArtifactCardWidgetOptions,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		const { ownerDocument } = parent;
		this.id = artifactCardId(card);
		this.showFolder = options.showFolder ?? true;
		this.element = h(ownerDocument, 'div', { className: 'ash-artifacts-item' });
		parent.append(this.element);
		this._register(toDisposable(() => this.element.remove()));
		this.button = this._register(new Button(this.element, {
			...defaultButtonStyles, presentation: 'secondary', label: card.title, title: card.title,
			ariaLabel: `${card.title}, ${card.detail}`, onClick: options.onOpen,
		}));
		const button = this.button.element;
		button.classList.add('ash-artifacts-card', card.kind);
		button.dataset.artifactId = this.id;
		if (card.workspaceKey) button.dataset.artifactWorkspace = card.workspaceKey;
		if (card.artifactResource) button.dataset.artifactResource = card.artifactResource;

		const illustration = h(ownerDocument, 'span', {
			className: 'ash-artifacts-illustration ash-artifact-type',
			attributes: { 'aria-hidden': 'true', 'data-artifact-kind': card.kind },
		});
		appendArtifactIcon(card.kind, illustration);
		const cover = h(ownerDocument, 'span', { className: 'ash-artifacts-cover' });
		cover.dataset.layout = card.previewLayout ?? 'frame';
		illustration.append(cover);
		button.prepend(illustration);
		this.date = h(ownerDocument, 'time', { className: 'ash-artifacts-card-detail', attributes: { id: detailIds.nextId() } }) as HTMLTimeElement;
		const timestamp = card.modifiedAt ?? card.createdAt;
		if (timestamp !== undefined) this.date.dateTime = new Date(timestamp).toISOString();
		this.updateDate();
		button.setAttribute('aria-describedby', this.date.id);
		button.append(this.date);

		if (options.actions) this.createToolbar(options.actions);
		if (card.createPreview) this.coverPreview = this._register(new ArtifactCardPreview(cover, card, options));
	}

	updateDate(): void {
		const { modifiedAt, createdAt, showDetailWithDate, detail, folder } = this.card;
		const formatted = artifactDate(modifiedAt ?? createdAt);
		const label = (showDetailWithDate ? detail + ' · ' : '') + (this.showFolder && folder ? folder + ' · ' : '') + formatted.label;
		if (this.date.textContent !== label) this.date.textContent = label;
		if (this.date.title !== formatted.title) this.date.title = formatted.title;
	}

	get focusedPart(): 'card' | 'more' | undefined {
		const active = this.element.ownerDocument.activeElement;
		if (!this.element.contains(active)) return undefined;
		return active === this.button.element ? 'card' : 'more';
	}

	focus(part: 'card' | 'more' = 'card'): void {
		if (part === 'more' && this.menu) this.menu.focus();
		else this.button.focus();
	}

	hideMenu(): void { this.menu?.hide(); }

	get preview(): CardPreview | undefined { return this.coverPreview?.preview; }

	private createToolbar(actions: ArtifactCardActions): void {
		const { element: item, card, instantiation } = this;
		const contextMenus = instantiation.get(IContextMenuService);
		const context = this._register(instantiation.get(IContextKeyService).getContextKeyService(item).createScoped(item));
		const target = actions.bind(card, item, context, this._store);
		const toolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, item, Menus.ArtifactCardToolbar, {
			ariaLabel: card.title, contextKeyService: context,
			menuOptions: { arg: target, preserveEmptySubmenus: true },
			actionViewItemProvider: (action, options) => {
				if (!(action instanceof SubmenuItemAction) || action.item.submenu !== Menus.ArtifactCardContext) return undefined;
				return this.menu = new SubmenuEntryActionViewItem(action, {
					showContextMenu: delegate => contextMenus.showContextMenu({
						...delegate, anchorAlignment: AnchorAlignment.Right, gap: 6, iconPlacement: 'leading-with-trailing-check',
						menuTarget: { element: item }, getActionViewItem: folderSearchViewItem,
						getMenuClassName: () => 'ash-artifacts-card-menu', submenuClassName: 'ash-artifacts-folder-menu',
					}),
				}, { ...options, iconOnly: true, buttonPresentation: 'secondary', buttonClassName: 'ash-artifacts-more' },
					() => actions.getActions(card, action.actions));
			},
		} satisfies IMenuWorkbenchToolBarOptions));
		toolbar.element.classList.add('ash-artifacts-card-toolbar');
		const updateLabel = () => this.menu?.setLabel(this.menu.action.label, localize('sessions.artifacts.more', 'More actions for {0}', card.title));
		updateLabel();
		this._register(toolbar.onDidChangeMenuItems(updateLabel));
		this._register(addDisposableListener(item, 'contextmenu', event => {
			stopEvent(event);
			this.menu?.show();
		}));
		this._register(addDisposableListener(item, 'keydown', event => {
			if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
			stopEvent(event);
			this.menu?.show(true);
		}));
	}
}

/** Cards and folder thumbnails share cancellation, caching and visibility tracking. */
export class ArtifactCardPreview extends Disposable {
	private displayedPreview?: CardPreview;

	get preview(): CardPreview | undefined { return this.displayedPreview; }

	constructor(
		cover: HTMLElement,
		private readonly card: ArtifactCard,
		{ catalog, observe, preview }: Pick<ArtifactCardWidgetOptions, 'catalog' | 'observe' | 'preview'>,
	) {
		super();
		if (preview) {
			this.displayedPreview = preview;
			cover.append(preview.content);
		}
		const subscription = this._register(new MutableDisposable());
		const onVisibility = (visible: boolean) => {
			if (this.isDisposed) return;
			if (!visible) {
				subscription.clear();
				this.displayedPreview = undefined;
				cover.replaceChildren();
				return;
			}
			subscription.value = autorunWithStore((reader, store) => {
				const version = this.card.previewVersion?.read(reader);
				if (this.displayedPreview && this.displayedPreview.version === version) return;
				const controller = new AbortController();
				store.add(toDisposable(() => controller.abort()));
				void this.loadPreview(catalog, cover, version, controller.signal);
			});
		};
		this._register(observe ? observe(cover, onVisibility) : observeIntersection(cover, entry => onVisibility(entry.isIntersecting)));
	}

	private async loadPreview(catalog: ArtifactCardWidgetOptions['catalog'], cover: HTMLElement, version: CardPreview['version'], signal: AbortSignal): Promise<void> {
		try {
			const content = await (catalog ? catalog.getPreview(this.card, cover.ownerDocument, signal)
				: this.card.createPreview?.(cover.ownerDocument, signal));
			if (signal.aborted) return;
			this.displayedPreview = content ? { content, version } : undefined;
			if (content) cover.replaceChildren(content);
			else cover.replaceChildren();
		} catch {
			// A missing or unsupported preview must not prevent opening the artifact.
		}
	}
}
