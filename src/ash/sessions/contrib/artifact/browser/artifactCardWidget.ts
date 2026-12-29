import { h } from '../../../../base/browser/dom.js';
import { observeIntersection } from '../../../../base/browser/observer.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorunWithStore } from '../../../../base/common/observable.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { LibraryItem } from '../../library/browser/libraryWidgets.js';
import { appendArtifactIcon } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { ArtifactCardActions } from './artifactCardActions.js';
import { artifactCardId, type ArtifactCatalog } from './artifactCatalog.js';
import { artifactDate } from './artifactCatalogFilter.js';
import { folderSearchViewItem } from './artifactFolders.js';
import type { ArtifactCard } from './artifactWorkspaceRegistry.js';
import './artifactCardWidget.css';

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

export class ArtifactCardWidget extends LibraryItem {
	readonly id: string;
	private readonly date: HTMLTimeElement;
	private readonly coverPreview?: ArtifactCardPreview;
	private showFolder: boolean;
	private currentCard: ArtifactCard;

	get card(): ArtifactCard { return this.currentCard; }

	constructor(
		parent: HTMLElement,
		card: ArtifactCard,
		options: ArtifactCardWidgetOptions,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		const { actions, onOpen } = options;
		const date = h(parent.ownerDocument, 'time') as HTMLTimeElement;
		super(parent, {
			title: card.title, ariaLabel: `${card.title}, ${card.detail}`, detail: date, onOpen,
			menu: actions && {
				toolbar: Menus.ArtifactCardToolbar,
				bind: (_item, context, store) => actions.bind(card, context, store),
				getActions: items => actions.getActions(card, items),
				getActionViewItem: folderSearchViewItem, submenuClassName: 'ash-artifacts-folder-menu',
			},
		}, instantiation);
		this.id = artifactCardId(card);
		this.currentCard = card;
		this.showFolder = options.showFolder ?? true;
		const { button, illustration } = this;
		button.classList.add('ash-artifacts-card', card.kind);
		button.dataset.artifactId = this.id;
		if (card.workspaceKey) button.dataset.artifactWorkspace = card.workspaceKey;
		if (card.artifactResource) button.dataset.artifactResource = card.artifactResource;
		illustration.classList.add('ash-artifact-type');
		illustration.dataset.artifactKind = card.kind;
		appendArtifactIcon(card.kind, illustration);
		this.date = date;
		this.updateDate();
		if (card.createPreview) {
			const cover = this.createCover(card.previewLayout);
			this.coverPreview = this._register(new ArtifactCardPreview(cover, card, options));
		}
	}

	/** File dates can arrive after a preview has started loading. Only rebuild for changes outside the detail line. */
	tryUpdate(card: ArtifactCard, showFolder: boolean): boolean {
		if (this.card === card && this.showFolder === showFolder) return true;
		const { modifiedAt, folder, ...rest } = card;
		const { modifiedAt: previousDate, folder: previousFolder, ...previous } = this.card;
		if (!structuralEquals(previous, rest)) return false;
		this.currentCard = card;
		if (previousDate !== modifiedAt || previousFolder !== folder || this.showFolder !== showFolder) {
			this.showFolder = showFolder;
			this.updateDate();
		}
		return true;
	}

	updateDate(): void {
		const { modifiedAt, createdAt, showDetailWithDate, detail, folder } = this.card;
		const timestamp = modifiedAt ?? createdAt;
		const dateTime = timestamp === undefined ? '' : new Date(timestamp).toISOString();
		if (this.date.dateTime !== dateTime) this.date.dateTime = dateTime;
		const formatted = artifactDate(timestamp);
		const label = (showDetailWithDate ? detail + ' · ' : '') + (this.showFolder && folder ? folder + ' · ' : '') + formatted.label;
		if (this.date.textContent !== label) this.date.textContent = label;
		if (this.date.title !== formatted.title) this.date.title = formatted.title;
	}

	get preview(): CardPreview | undefined { return this.coverPreview?.preview; }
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
