import { csvExport } from '../../../common/delimitedText.js';
import { ArtifactDraftEditor } from '../../artifact/browser/artifactDraftEditor.js';
import type { ArtifactDraft } from '../../artifact/common/artifactDraftService.js';
import { DataEditorWidget } from './dataEditorWidget.js';
import { dataVersions } from './dataVersions.js';
import { dataEditorId } from './dataDraft.js';

export class DataEditor extends ArtifactDraftEditor<DataEditorWidget> {
	public static readonly ID = dataEditorId;
	protected override readonly responsiveToolbar = true;
	protected override readonly kind = 'data' as const;
	protected override readonly exportFormat = csvExport;

	protected override createWidget(document: Document, title: string, source: ArtifactDraft): DataEditorWidget {
		if (source.kind !== 'data') throw new TypeError('Unexpected artifact kind');
		return this.instantiation.createInstance(DataEditorWidget, document, title, source);
	}

	protected override versions(source: ArtifactDraft) {
		if (source.kind !== 'data') throw new TypeError('Unexpected artifact kind');
		return dataVersions(this.store, source);
	}
}
