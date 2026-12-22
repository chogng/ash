import './sheetsDrafts.js';
import { registerArtifactProperties } from '../../artifact/browser/artifactProperties.js';
import { SheetPropertiesViewPane } from './sheetPropertiesView.js';
import { registerSheetsCatalog } from './sheetsCatalog.js';
import { getActiveElement } from '../../../../base/browser/dom.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { isResourceDiffEditorInput } from '../../../../workbench/common/editor.js';
import { getArtifactTitle } from '../../artifact/browser/artifactKindPresentation.js';
import { SheetsEditor } from './sheetsEditor.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { SheetsService } from './sheetsService.js';
import { ISheetsService } from '../common/sheetsService.js';

registerSingleton(ISheetsService, SheetsService, InstantiationType.Delayed);
registerArtifactProperties(SheetPropertiesViewPane);
registerSheetsCatalog('sheet');

registerEditorPane({
	id: SheetsEditor.ID,
	get name() { return getArtifactTitle('sheet'); },
	canOpen: input => input.editorId === SheetsEditor.ID && !isResourceDiffEditorInput(input) ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create(options) { return options.instantiationService!.createInstance(SheetsEditor); },
});

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type, priority: 95, name: `sessionsSheets${type}`,
		getProvider: accessor => {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement | null;
			const pane = focused && SheetsEditor.getFocused(focused);
			if (!pane) return undefined;
			return new AccessibleContentProvider(AccessibleViewProviderId.Artifacts, { type },
				() => type === AccessibleViewType.Help ? pane.getAccessibilityHelp() : pane.getAccessibleContent(),
				() => focused.focus(), AccessibilityVerbositySettingId.Artifacts);
		},
	});
}
