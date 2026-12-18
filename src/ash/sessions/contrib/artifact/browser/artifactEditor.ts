import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { type IDimension } from '../../../../base/browser/dom.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { localize } from '../../../../nls.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { resolveArtifactWorkspaceDocument, type IArtifactWorkspaceDocument } from './artifactWorkspaceRegistry.js';
import { ArtifactCatalogView } from './artifactCatalogView.js';
import { ArtifactWorkspaceHost } from './artifactWorkspaceHost.js';
import './artifactEditor.css';

export class ArtifactEditor extends EditorPane {
	public static getFocused(element: HTMLElement): ArtifactCatalogView | ArtifactWorkspaceHost | undefined {
		return ArtifactWorkspaceHost.getFocused(element) ?? ArtifactCatalogView.getFocused(element);
	}

	public readonly id = 'sessions.editor.artifacts';
	private parent!: HTMLElement;
	private page: ArtifactCatalogView | ArtifactWorkspaceHost | undefined;
	private document: IArtifactWorkspaceDocument | undefined;
	public override getTitleControl(): HTMLElement | undefined { return this.page?.titlebarContent; }

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
	) { super('sessions.editor.artifacts', themeService, storageService); }

	public override create(parent: HTMLElement): void {
		this.parent = parent;
		super.create(parent);
	}

	public override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		this.clearInput();
		const owner = this.parent.ownerDocument;
		if (input.resource.path === '/page') {
			this.page = this.instantiation.createInstance(ArtifactCatalogView, owner);
		} else {
			const document = await resolveArtifactWorkspaceDocument(this.instantiation, input.resource);
			signal.throwIfAborted();
			if (!document) {
				throw new Error(localize('sessions.artifacts.linkUnavailable', 'This artifact is unavailable.'));
			}
			this.document = document;
			this.page = this.instantiation.createInstance(ArtifactWorkspaceHost, owner, document, async () => {
				this.document = undefined;
				await this.group?.closeEditor(input, { skipConfirmation: true });
			});
		}
		if (this.page.titlebarContent) this.createEditorToolbar(this.page.titlebarContent, this.parent);
		this.parent.append(this.page.domNode);
	}

	public async confirmClose(): Promise<boolean> { return !await this.document?.confirmDiscard(); }
	public override clearInput(): void {
		this.page?.dispose();
		this.page = undefined;
		this.document = undefined;
	}
	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.page?.setVisible(visible);
	}
	public override layout(dimension: IDimension): void { this.page?.layout(dimension); }
	public override focus(): void { this.page?.focus(); }
}
