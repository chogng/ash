import './changesMultiDiffSource.contribution.js';
import './changesEditorActions.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { getSessionsChangesAccessibilityProviders } from './sessionsChangesAccessibilityHelp.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IChangesViewService } from '../../sessions/common/changesViewService.js';
import { ChangesViewService } from './changesViewService.js';
import { ISessionChangesService } from '../../../services/sessions/common/sessionChangesService.js';
import { SessionChangesService } from './sessionChangesService.js';

registerSingleton(IChangesViewService, ChangesViewService, InstantiationType.Delayed);
registerSingleton(ISessionChangesService, SessionChangesService, InstantiationType.Delayed);

for (const provider of getSessionsChangesAccessibilityProviders()) {
	AccessibleViewRegistry.register(provider);
}
