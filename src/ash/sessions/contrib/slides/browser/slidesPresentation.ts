import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { Action } from '../../../../base/common/actions.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IndexRailList } from '../../../../workbench/contrib/indexRail/browser/indexRailList.js';
import { ArtifactPresentationToolbar } from '../../artifact/browser/artifactPresentationToolbar.js';
import type { CanvasFrameNavigator } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { createSlideThumbnail, slideGridLayout } from './slideThumbnail.js';

/** The presentation grid only navigates visible slides. It leaves the editing grid and its selection tools alone. */
export class SlidesPresentation extends Disposable {
	private readonly grid = this._register(new MutableDisposable<IndexRailList<CanvasShape>>());
	private readonly thumbnails: Action;

	constructor(
		private readonly pages: CanvasFrameNavigator, private readonly editor: CanvasEditorWidget,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.thumbnails = this._register(new Action('slides.preview.thumbnails', '', '', true, () => this.toggleGrid()));
		this.thumbnails.label = this.thumbnails.tooltip = localize('sessions.artifacts.slides.thumbnails', 'Slide thumbnails');
		this.thumbnails.icon = Lxicon.layoutGrid;
		this.thumbnails.checked = false;
		this._register(instantiation.createInstance(ArtifactPresentationToolbar, pages.presentation, pages.presentationControls, [this.thumbnails]));
		this._register(addDisposableListener(pages.presentation.domNode, 'keydown', event => {
			if (!this.grid.value || event.defaultPrevented || event.isComposing || event.key !== 'Escape') return;
			stopEvent(event);
			this.toggleGrid();
		}, true));
		this._register(pages.onDidChangeSelection(() => this.grid.value?.setActive(pages.selectedId)));
		this._register(editor.workingCopy.model.onDidChange(() => this.grid.value?.render(pages.presentationFrames)));
	}

	private toggleGrid(): void {
		const { pages } = this;
		const open = !this.grid.value;
		this.thumbnails.checked = open;
		if (!open) {
			this.grid.clear();
			pages.focus();
			return;
		}
		const grid = this.grid.value = new IndexRailList<CanvasShape>(pages.presentation.domNode.ownerDocument, {
			label: this.thumbnails.label, listClassName: 'ash-slide-thumbnails', ariaCurrent: 'page',
			getId: frame => frame.id,
			createItem: row => createSlideThumbnail(row.button, this.editor, row.store),
			onSelect: id => pages.select(id),
		}, () => this.toggleGrid());
		grid.element.setAttribute('aria-label', this.thumbnails.label);
		grid.element.onwheel = event => event.stopPropagation();
		pages.presentation.domNode.prepend(grid.element);
		grid.setInline(true, slideGridLayout);
		grid.render(pages.presentationFrames);
		grid.setActive(pages.selectedId);
		grid.focus();
	}
}
