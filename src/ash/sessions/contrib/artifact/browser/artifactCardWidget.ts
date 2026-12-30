import { h } from '../../../../base/browser/dom.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { type LibraryCoverContent, type LibraryCoverObserver, LibraryCoverPreview, LibraryItem } from '../../library/browser/libraryWidgets.js';
import { appendArtifactIcon } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { ArtifactCardActions } from './artifactCardActions.js';
import { artifactCardId, type ArtifactCatalog, type ArtifactCard } from './artifactCatalog.js';
import { artifactDate } from './artifactCatalogFilter.js';
import { getArtifactMenuInputItem } from './artifactContextMenu.js';
import './artifactCardWidget.css';

export interface ArtifactCardWidgetOptions {
	readonly onOpen: () => void;
	readonly actions?: ArtifactCardActions;
	readonly showFolder?: boolean;
	readonly catalog?: Pick<ArtifactCatalog, 'getPreview'>;
	/** A grid can share one observer and keep the mounted preview across reordering. */
	readonly observe?: LibraryCoverObserver['observe'];
	readonly preview?: LibraryCoverContent;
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
				getActionViewItem: getArtifactMenuInputItem, submenuClassName: 'ash-artifacts-folder-menu',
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

	get preview(): LibraryCoverContent | undefined { return this.coverPreview?.preview; }
}

export class ArtifactCardPreview extends LibraryCoverPreview {
	constructor(
		cover: HTMLElement,
		card: ArtifactCard,
		{ catalog, observe, preview }: Pick<ArtifactCardWidgetOptions, 'catalog' | 'observe' | 'preview'>,
	) {
		super(cover, (owner, signal) => catalog ? catalog.getPreview(card, owner, signal) : card.createPreview?.(owner, signal),
			{ observe, preview, previewVersion: card.previewVersion });
	}
}
