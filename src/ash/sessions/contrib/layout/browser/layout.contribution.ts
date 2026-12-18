import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { ISessionEditorWorkingSetService } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { DesktopLayoutController } from './desktopLayoutController.js';

registerSingleton(ISessionEditorWorkingSetService, DesktopLayoutController, InstantiationType.Delayed);
