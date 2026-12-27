import { Event } from '../../../../base/common/event.js';
import { ScrollbarVisibility } from '../../../../base/common/scrollable.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import './media/sidebysideeditor.css';
import { h, type IDimension } from '../../../../base/browser/dom.js';
import { Orientation, SplitView } from '../../../../base/browser/ui/splitview/splitview.js';
import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { EditorPane } from './editorPane.js';
import { isResourceDiffEditorInput, type IResourceEditorInput, type IEditorPane } from '../../../common/editor.js';

/** Hosts two resource panes with independent lifetimes and a shared editor tab. */
export class SideBySideEditor extends EditorPane implements IEditorPane {
	private splitView: SplitView<number> | undefined;

	constructor(
		readonly id: string,
		private readonly secondaryPane: EditorPane,
		private readonly primaryPane: EditorPane,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
	) {
		super(id, themeService, storageService);
		this._register(secondaryPane);
		this._register(primaryPane);
	}

	public override create(parent: HTMLElement): void {
		if (this.splitView) throw new ReferenceError('Side-by-side editor has already been created');
		const container = h(parent.ownerDocument, 'div');
		container.className = 'ash-side-by-side-editor';
		const left = h(parent.ownerDocument, 'section');
		left.className = 'ash-side-by-side-editor-secondary';
		left.setAttribute('aria-label', localize('sideBySideEditor.original', 'Original'));
		const right = h(parent.ownerDocument, 'section');
		right.className = 'ash-side-by-side-editor-primary';
		right.setAttribute('aria-label', localize('sideBySideEditor.modified', 'Modified'));
		container.append(left, right);
		parent.append(container);
		super.create(container);
		this.secondaryPane.group = this.group;
		this.primaryPane.group = this.group;
		this.secondaryPane.create(left);
		this.primaryPane.create(right);
		const split = this.splitView = this._register(new SplitView<number>(container, {
			orientation: Orientation.HORIZONTAL,
			scrollbarVisibility: ScrollbarVisibility.Auto,
			styles: { separatorBorder: 'var(--ash-border)' },
		}));
		const child = (element: HTMLElement, pane: EditorPane) => ({
			element, onDidChange: Event.None, minimumSize: 240, maximumSize: Infinity,
			layout: (width: number, _offset: number, height: number) => pane.layout({ width, height }),
		});
		split.addViews([
			{ view: child(left, this.secondaryPane), sizing: { type: 'distribute' } },
			{ view: child(right, this.primaryPane), sizing: { type: 'distribute' } },
		]);
		this._register(split.onDidSashReset(() => split.distributeViewSizes()));
		this._register(toDisposable(() => container.remove()));
	}

	public override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		if (!isResourceDiffEditorInput(input)) throw new TypeError('Side-by-side editor requires two inputs');
		if (!this.splitView) throw new ReferenceError('Side-by-side editor has not been created');
		throwIfCancelled(signal, 'Side-by-side editor loading was cancelled');
		const results = await Promise.allSettled([
			this.secondaryPane.setInput(input.original, signal),
			this.primaryPane.setInput(input.modified, signal),
		]);
		const failure = results.find(result => result.status === 'rejected');
		if (failure?.status === 'rejected') {
			this.clearInput();
			throw failure.reason;
		}
		try {
			throwIfCancelled(signal, 'Side-by-side editor loading was cancelled');
		} catch (error) {
			this.clearInput();
			throw error;
		}
	}

	public override clearInput(): void {
		this.secondaryPane.clearInput();
		this.primaryPane.clearInput();
	}

	public override layout(dimension: IDimension): void {
		this.splitView?.layout(Math.max(0, dimension.width), Math.max(0, dimension.height));
	}

	public override setVisible(visibility: boolean): void {
		super.setVisible(visibility);
		this.secondaryPane.setVisible(visibility);
		this.primaryPane.setVisible(visibility);
	}

	public override focus(): void { this.primaryPane.focus(); }

	public getSecondaryEditorPane(): IEditorPane { return this.secondaryPane; }
	public getPrimaryEditorPane(): IEditorPane { return this.primaryPane; }
}
