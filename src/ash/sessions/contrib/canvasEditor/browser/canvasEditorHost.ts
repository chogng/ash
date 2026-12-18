import { addDisposableListener, getWindow, type IDimension } from '../../../../base/browser/dom.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';

import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { ICanvasEditorService } from './canvasEditorService.js';
import { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import { createCanvasEditorContributionFactory } from './canvasEditorExtensions.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';

/** The host retains canvas state while the window editor service owns one document per workspace. */
export class CanvasEditorHost extends Disposable {
	private document!: CanvasWorkingCopy;
	public get workingCopy(): CanvasWorkingCopy { return this.document; }
	public domNode!: HTMLElement;
	public editor!: CanvasEditorWidget;

	constructor(
		private readonly mode: ArtifactWorkspaceId,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILifecycleService private readonly lifecycle: ILifecycleService,
		@ICanvasEditorService private readonly canvasEditors: ICanvasEditorService,
	) { super(); }

	public create(parent: HTMLElement, document?: CanvasWorkingCopy): void {
		this.document = document ?? this.canvasEditors.getDocument(this.mode);
		this.editor = this._register(this.instantiationService.createInstance(CanvasEditorWidget, parent.ownerDocument, this.workingCopy, createCanvasEditorContributionFactory(this.instantiationService)));
		this.domNode = this.editor.domNode;
		parent.append(this.domNode);
		this.editor.initialize();
		const updateRestoring = () => {
			this.domNode.inert = this.workingCopy.isRestoring;
			this.domNode.setAttribute('aria-busy', String(this.workingCopy.isRestoring));
		};
		this._register(this.workingCopy.onDidChange(updateRestoring));
		updateRestoring();
		this._register(addDisposableListener(this.domNode, 'focusin', () => this.canvasEditors.setActiveEditor(this.editor)));
		this._register(addDisposableListener(getWindow(this.domNode), 'beforeunload', (event: BeforeUnloadEvent) => {
			if (!this.workingCopy.automaticallySaves && this.workingCopy.isDirty && !this.lifecycle.willShutdown) { event.preventDefault(); event.returnValue = ''; }
		}));
		this._register(addDisposableListener(getWindow(this.domNode), 'pagehide', () => {
			if (this.workingCopy.automaticallySaves) { void this.workingCopy.flushAutoSave(); }
		}));
	}

	public clearInput(): void { this.setVisible(false); }
	public setVisible(visibility: boolean): void {
		const visible = visibility;
		this.editor.setVisible(visible);
		if (visible) this.canvasEditors.setActiveEditor(this.editor);
		else if (this.canvasEditors.activeEditor.get() === this.editor) this.canvasEditors.setActiveEditor(undefined);
	}
	protected override disposeCore(): void {
		if (this.editor) this.clearInput();
		super.disposeCore();
		this.domNode?.remove();
	}
	public focus(): void { this.editor.focus(); }
	public layout(dimension: IDimension): void { this.editor.layout(dimension); }
	public async save(): Promise<void> { await this.workingCopy.save(new AbortController().signal); }
	public async saveAs(resource: URI): Promise<void> { await this.workingCopy.saveAs(resource, new AbortController().signal); }
}
