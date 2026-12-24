import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ISessionEditorWorkingSetService } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { BaseLayoutController } from './baseSessionLayoutController.js';
import { DesktopLayoutController } from './desktopLayoutController.js';

registerSingleton(ISessionEditorWorkingSetService, DesktopLayoutController, InstantiationType.Delayed);

registerWorkbenchContribution('sessions.contrib.sidePaneLayout', WorkbenchPhase.BlockRestore,
	() => BaseLayoutController.registerSidePaneToggleAction());
