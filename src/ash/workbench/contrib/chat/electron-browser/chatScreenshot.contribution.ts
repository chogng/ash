import { AppWindowScreenshotContribution } from './actions/chatAppWindowScreenshotActions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../common/contributions.js';

// Install gesture listeners before restored inputs can receive their first paste or drop.
registerWorkbenchContribution('workbench.contrib.chatScreenshot', WorkbenchPhase.BlockRestore, accessor =>
	accessor.get(IInstantiationService).createInstance(AppWindowScreenshotContribution));
