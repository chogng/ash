import '../../artifact/browser/artifactDrafts.contribution.js';
import { sheetShareSource } from './sheetShare.js';
import './sheetPreview.css';
import { h } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { isResourceDiffEditorInput } from '../../../../workbench/common/editor.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { registerArtifactDraftCatalog } from '../../artifact/browser/artifactDraftCatalog.js';
import { registerArtifactProperties } from '../../artifact/browser/artifactProperties.js';
import { formatItems, registerSheetActions } from './sheetActions.js';
import { SheetEditorWidget } from './sheetEditorWidget.js';
import { SheetPropertiesViewPane } from './sheetPropertiesView.js';
import { registerSheetViewActions } from './sheetViewActions.js';
import { SheetsEditor } from './sheetsEditor.js';

registerSheetActions();
registerSheetViewActions();
registerWorkbenchContribution('sessions.sheets.toolbar', WorkbenchPhase.BlockRestore, accessor => {
	const views = accessor.get(IActionViewItemService);
	const store = new DisposableStore();
	for (const { name, submenu } of formatItems) {
		store.add(views.register(Menus.ArtifactFloatingToolbar, submenu, (_action, options) => {
			const editor = options.actionContext;
			return editor instanceof SheetEditorWidget ? editor.toolbar.createMenuItem(name, options) : undefined;
		}));
	}
	return store;
});

registerArtifactProperties(SheetPropertiesViewPane);
registerArtifactDraftCatalog('sheet', (owner, draft) => {
	const table = h(owner, 'span', { className: 'ash-artifacts-table' });
	const columns = Math.min(5, draft.columnCount);
	for (let row = 0; row < 8; row++) {
		const cells = Array.from({ length: columns }, (_, column) => h(owner, 'span', {}, draft.rows[row]?.[column]?.slice(0, 64) ?? ''));
		table.append(h(owner, 'span', {}, ...cells));
	}
	return table;
}, sheetShareSource);

registerEditorPane({
	id: SheetsEditor.ID,
	get name() { return getArtifactTitle('sheet'); },
	canOpen: input => input.editorId === SheetsEditor.ID && !isResourceDiffEditorInput(input) ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create(options) { return options.instantiationService!.createInstance(SheetsEditor, SheetsEditor.ID); },
});
