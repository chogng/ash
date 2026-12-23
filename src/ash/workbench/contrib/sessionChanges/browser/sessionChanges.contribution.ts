import './changesMultiDiffSource.contribution.js';
import './changesEditorActions.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { registerEditorPane } from '../../../browser/editor.js';
import { EditorPaneMatch } from '../../../browser/parts/editor/editorPane.js';
import { SessionChangesEditor } from './sessionChangesEditor.js';
import { getSessionsChangesAccessibilityProviders } from './sessionsChangesAccessibilityHelp.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IChangesViewService } from '../../sessions/common/changesViewService.js';
import { ChangesViewService } from './changesViewService.js';
import { ISessionChangesService } from '../../../services/sessions/common/sessionChangesService.js';
import { SessionChangesService } from './sessionChangesService.js';

registerSingleton(IChangesViewService, ChangesViewService, InstantiationType.Delayed);
registerSingleton(ISessionChangesService, SessionChangesService, InstantiationType.Delayed);

registerEditorPane({
	id: SessionChangesEditor.ID,
	name: 'Changes',
	canOpen: input => input.resource.scheme === 'ash-session-changes' ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(SessionChangesEditor, { showFileList: true }),
});

for (const provider of getSessionsChangesAccessibilityProviders()) {
	AccessibleViewRegistry.register(provider);
}
