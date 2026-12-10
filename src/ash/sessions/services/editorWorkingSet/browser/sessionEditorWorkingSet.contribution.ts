import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { ISessionEditorWorkingSetService } from '../common/sessionEditorWorkingSetService.js';
import { SessionEditorWorkingSetService } from './sessionEditorWorkingSetService.js';

registerSingleton(ISessionEditorWorkingSetService, SessionEditorWorkingSetService, InstantiationType.Delayed);
