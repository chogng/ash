import { csvExport } from '../../../common/delimitedText.js';
import { ArtifactDraftEditor } from '../../artifact/browser/artifactDraftEditor.js';
import type { ArtifactDraft } from '../../artifact/common/artifactDraftService.js';
import { SheetEditorWidget } from './sheetEditorWidget.js';
import { workbookVersions } from './workbookVersions.js';
import { sheetEditorId } from './sheetDraft.js';

export class SheetsEditor extends ArtifactDraftEditor<SheetEditorWidget> {
	public static readonly ID = sheetEditorId;
	protected override readonly kind = 'sheet' as const;
	protected override readonly exportFormat = csvExport;

	protected override createWidget(document: Document, title: string, source: ArtifactDraft): SheetEditorWidget {
		if (source.kind !== 'sheet') throw new TypeError('Unexpected artifact kind');
		return this.instantiation.createInstance(SheetEditorWidget, document, title, source, this.artifactEditorToolbar.domNode);
	}

	protected override versions(source: ArtifactDraft) {
		if (source.kind !== 'sheet') throw new TypeError('Unexpected artifact kind');
		return workbookVersions(this.store, source);
	}
}
