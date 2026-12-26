import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { type IDimension } from '../../../../base/browser/dom.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { localize } from '../../../../nls.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { resolveArtifactWorkspaceDocument, type IArtifactWorkspaceDocument } from './artifactWorkspaceRegistry.js';
import { ArtifactWorkspaceHost } from './artifactWorkspaceHost.js';
import './artifactEditor.css';

export class ArtifactEditor extends EditorPane {
	public static readonly ID = 'sessions.editor.artifacts';
	public readonly id = ArtifactEditor.ID;
	private parent!: HTMLElement;
	private workspace: ArtifactWorkspaceHost | undefined;
	private document: IArtifactWorkspaceDocument | undefined;
	public override getTitleControl(): HTMLElement | undefined { return this.workspace?.editorToolbarElement; }

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
	) { super(ArtifactEditor.ID, themeService, storageService); }

	public override create(parent: HTMLElement): void {
		this.parent = parent;
		super.create(parent);
	}

	public override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		this.clearInput();
		const owner = this.parent.ownerDocument;
		const document = await resolveArtifactWorkspaceDocument(this.instantiation, input.resource);
		signal.throwIfAborted();
		if (!document) {
			throw new Error(localize('sessions.artifacts.linkUnavailable', 'This artifact is unavailable.'));
		}
		this.document = document;
		this.workspace = this.instantiation.createInstance(ArtifactWorkspaceHost, owner, document, async () => {
			this.document = undefined;
			await this.group?.closeEditor(input, { skipConfirmation: true });
		});
		this.createEditorToolbar(this.workspace.editorToolbarElement, this.parent);
		this.parent.append(this.workspace.domNode);
	}

	public async confirmClose(): Promise<boolean> { return !await this.document?.confirmDiscard(); }
	public override clearInput(): void {
		this.workspace?.dispose();
		this.workspace = undefined;
		this.document = undefined;
	}
	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.workspace?.setVisible(visible);
	}
	public override layout(dimension: IDimension): void { this.workspace?.layout(dimension); }
	public override focus(): void { this.workspace?.focus(); }
}
