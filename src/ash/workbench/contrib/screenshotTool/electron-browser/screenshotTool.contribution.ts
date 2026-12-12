import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../common/contributions.js';
import { IScreenshotToolService } from '../browser/screenshotTool.js';
import { AppWindowScreenshotService, IAppWindowScreenshotService } from './appWindowScreenshot.js';
import { NativeScreenshotToolService } from './nativeScreenshotToolService.js';
import { IScreenCaptureSetupService, ScreenCaptureSetupService } from './screenCaptureSetup.js';
import { ScreenshotShortcut } from './screenshotShortcuts.js';

registerSingleton(IScreenshotToolService, NativeScreenshotToolService, InstantiationType.Delayed);
registerSingleton(IScreenCaptureSetupService, ScreenCaptureSetupService, InstantiationType.Delayed);
registerSingleton(IAppWindowScreenshotService, AppWindowScreenshotService, InstantiationType.Delayed);

registerWorkbenchContribution('workbench.contrib.screenshotTool', WorkbenchPhase.BlockRestore, accessor =>
	accessor.get(IInstantiationService).createInstance(ScreenshotShortcut));
