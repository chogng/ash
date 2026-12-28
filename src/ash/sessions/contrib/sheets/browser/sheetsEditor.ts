import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { ArtifactDraftEditor } from '../../artifact/browser/artifactDraftEditor.js';
import type { ArtifactDraft } from '../../artifact/common/artifactDraftService.js';
import { SheetEditorWidget } from './sheetEditorWidget.js';
import { ISheetWorkerStartup } from './sheetWorkerClient.js';
import { workbookVersions } from './workbookVersions.js';
import { sheetEditorId } from './sheetDraft.js';

export class SheetsEditor extends ArtifactDraftEditor<SheetEditorWidget> {
	public static readonly ID = sheetEditorId;
	private readonly worker = this.instantiation.get(ISheetWorkerStartup);
	protected override readonly kind = 'sheet' as const;

	override setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		this.worker.prepare();
		return super.setInput(input, signal);
	}

	protected override createWidget(document: Document, title: string, source: ArtifactDraft): SheetEditorWidget {
		if (source.kind !== 'sheet') throw new TypeError('Unexpected artifact kind');
		return this.instantiation.createInstance(SheetEditorWidget, document, title, source, this.artifactEditorToolbar, this.worker, () => this.showVersions(source));
	}

	protected override versions(source: ArtifactDraft) {
		if (source.kind !== 'sheet') throw new TypeError('Unexpected artifact kind');
		return workbookVersions(this.store, source);
	}
}
