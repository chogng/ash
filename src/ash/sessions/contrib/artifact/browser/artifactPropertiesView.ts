import './artifactPropertiesView.css';
import { h } from '../../../../base/browser/dom.js';
import { type DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorunWithStore, observableFromEvent, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { ViewPane, type IViewPaneOptions } from '../../../../workbench/browser/parts/views/viewPane.js';
import type { IEditorPane } from '../../../../workbench/common/editor.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import type { ArtifactPropertiesOptions } from './artifactProperties.js';

/** Follow the Artifacts group even when focus moves into the conversation or the properties pane. */
export abstract class ArtifactPropertiesViewPane extends ViewPane {
	constructor(
		protected readonly contribution: ArtifactPropertiesOptions,
		container: HTMLElement,
		options: IViewPaneOptions,
		@IEditorPart editors: IEditorPart,
	) {
		super(container, options);
		this.contentElement.classList.add('ash-artifact-editor-properties');
		this.contentElement.tabIndex = 0;
		const group = (editors as EditorParts).artifactsGroup;
		const visible = observableFromEvent(this, this.onDidChangeBodyVisibility, () => this.isBodyVisible());
		const active = observableSignalFromEvent(this, group.onDidChangeEditors).map(() => group.activePane);
		this._register(autorunWithStore((reader, store) => {
			const pane = visible.read(reader) && active.read(reader);
			if (!pane) return;
			this.renderProperties(pane, store);
			store.add(toDisposable(() => this.contentElement.replaceChildren()));
		}));
	}

	protected abstract renderProperties(pane: IEditorPane, store: DisposableStore): void;

	protected field(label: string): HTMLElement {
		const document = this.contentElement.ownerDocument;
		const value = h(document, 'dd');
		this.contentElement.append(h(document, 'dl', {}, h(document, 'dt', {}, label), value));
		return value;
	}

	public override focus(): void { this.contentElement.focus(); }
}
