import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import type { IOutputChannel } from '../../../services/output/common/output.js';
import { ITaskService } from '../common/taskService.js';
import { AbstractTaskService } from './abstractTaskService.js';
import { TerminalTaskSystem } from './terminalTaskSystem.js';

/** The browser host executes tasks through the existing terminal task system. */
export class TaskService extends AbstractTaskService {
	protected override createTerminalTaskSystem(output: IOutputChannel): TerminalTaskSystem {
		return this.instantiationService.createInstance(TerminalTaskSystem, output);
	}
}

// Debug and Testing resolve Tasks during startup. The constructor registers
// ${defaultBuildTask} before launch configuration resolution can use it.
registerSingleton(ITaskService, TaskService, InstantiationType.Eager);
