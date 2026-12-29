import './canvasViews.css';
import { h } from '../../../../base/browser/dom.js';
import { type DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorunWithStore, observableFromEvent } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { ViewPane, type IViewPaneOptions } from '../../../../workbench/browser/parts/views/viewPane.js';
import { ICanvasEditorService } from './canvasEditorService.js';
import type { CanvasPropertiesOptions } from './canvasProperties.js';
import { canvasPropertiesHelp, canvasSelectionHelp } from './properties/canvasPropertiesHelp.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import type { ICanvasModeProperties } from './canvasEditorBrowser.js';

export const CanvasPropertiesViewContext = new RawContextKey<string>('sessions.canvasPropertiesView', '');

/** The pane borrows the active editor's controls and releases them when hidden. */
export abstract class CanvasPropertiesViewPane extends ViewPane {
	constructor(
		private readonly contribution: CanvasPropertiesOptions,
		container: HTMLElement,
		options: IViewPaneOptions,
		@ICanvasEditorService private readonly editors: ICanvasEditorService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IInstantiationService protected readonly instantiation: IInstantiationService,
	) {
		super(container, options);
		this.contentElement.classList.add('ash-design-properties-view');
		this.contentElement.tabIndex = 0;
		CanvasPropertiesViewContext.bindTo(this._register(contextKeys.createScoped(this.contentElement))).set(options.id);
		const empty = h(container.ownerDocument, 'p', { className: 'ash-design-panel-message' });
		empty.textContent = localize('sessions.design.propertiesEmpty', 'Select one object to edit its properties.');
		this.contentElement.append(empty);
		const visible = observableFromEvent(this, this.onDidChangeBodyVisibility, () => this.isBodyVisible());
		this._register(autorunWithStore((reader, store) => {
			// Cached panes must never take the active editor's controls from another container.
			if (!visible.read(reader)) return;
			const editor = editors.activeEditor.read(reader);
			if (editor?.workingCopy.kind !== contribution.kind) return;
			const properties = editor.properties.domNode;
			properties.setAttribute('aria-label', localize(contribution.localizationKey, contribution.title));
			this.renderProperties(editor, store);
			this.contentElement.append(properties);
			store.add(toDisposable(() => properties.remove()));
			const docked = store.add(new MutableDisposable());
			const refresh = (): void => {
				const mode = this.getModeProperties(editor);
				if (mode) docked.value ??= mode.dockProperties(this.contentElement);
				else docked.clear();
				empty.hidden = editor.hasProperties || !!mode;
			};
			store.add(editor.onDidChangeView(refresh));
			refresh();
		}));
	}

	protected abstract renderProperties(editor: CanvasEditorWidget, store: DisposableStore): void;

	protected getModeProperties(_editor: CanvasEditorWidget): ICanvasModeProperties | undefined { return undefined; }

	protected getSectionHelp(editor?: CanvasEditorWidget): string[] {
		const pageView = editor?.workingCopy.pageViewOptions;
		return pageView ? [pageView.propertiesHelp()] : [canvasPropertiesHelp(), canvasSelectionHelp()];
	}

	public getPropertiesHelp(): string {
		const editor = this.editors.activeEditor.get();
		const mode = editor && this.getModeProperties(editor);
		return mode?.propertiesHelp ?? [localize(this.contribution.localizationKey, this.contribution.title), ...this.getSectionHelp(editor)].join('\n\n');
	}

	public override focus(): void {
		const editor = this.editors.activeEditor.get();
		if (editor?.workingCopy.kind === this.contribution.kind && editor.hasProperties && !editor.workingCopy.isBusy) editor.focusProperties();
		else this.contentElement.focus();
	}
}
