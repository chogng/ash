import './sheetPreview.css';
import { h } from '../../../../base/browser/dom.js';
import '../../artifact/browser/artifactDrafts.contribution.js';
import { registerArtifactProperties } from '../../artifact/browser/artifactProperties.js';
import { SheetPropertiesViewPane } from './sheetPropertiesView.js';
import { registerArtifactDraftCatalog } from '../../artifact/browser/artifactDraftCatalog.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { isResourceDiffEditorInput } from '../../../../workbench/common/editor.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { SheetsEditor } from './sheetsEditor.js';

registerArtifactProperties(SheetPropertiesViewPane);
registerArtifactDraftCatalog('sheet', (owner, draft) => {
	const table = h(owner, 'span', { className: 'ash-artifacts-table' });
	const columns = Math.min(5, draft.columnCount);
	for (let row = 0; row < 8; row++) {
		const cells = Array.from({ length: columns }, (_, column) => h(owner, 'span', {}, draft.rows[row]?.[column]?.slice(0, 64) ?? ''));
		table.append(h(owner, 'span', {}, ...cells));
	}
	return table;
});

registerEditorPane({
	id: SheetsEditor.ID,
	get name() { return getArtifactTitle('sheet'); },
	canOpen: input => input.editorId === SheetsEditor.ID && !isResourceDiffEditorInput(input) ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create(options) { return options.instantiationService!.createInstance(SheetsEditor, SheetsEditor.ID); },
});
