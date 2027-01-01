import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IDesignSystemContextService, IDesignSystemService } from '../common/designSystem.js';
import { DesignSystemContextService } from './designSystemContext.js';
import { DesignSystemService } from './designSystemService.js';

registerSingleton(IDesignSystemContextService, DesignSystemContextService, InstantiationType.Delayed);
registerSingleton(IDesignSystemService, DesignSystemService, InstantiationType.Delayed);
