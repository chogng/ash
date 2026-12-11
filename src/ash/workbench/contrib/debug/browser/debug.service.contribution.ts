import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IDebugVisualizerService, DebugVisualizerService } from '../common/debugVisualizers.js';
import { IDebugService } from '../common/debug.js';
import { DebugService } from './debugService.js';

// The extension host's startup lookup installs Debug's shutdown and storage listeners.
registerSingleton(IDebugService, DebugService, InstantiationType.Eager);
registerSingleton(IDebugVisualizerService, DebugVisualizerService, InstantiationType.Delayed);
