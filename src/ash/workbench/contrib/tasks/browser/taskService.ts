import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import type { IOutputChannel } from '../../../services/output/common/output.js';
import { ITaskService } from '../common/taskService.js';
import { AbstractTaskService } from './abstractTaskService.js';
import { TerminalInstanceService } from '../../terminal/browser/terminalInstanceService.js';
import { TerminalTaskSystem } from './terminalTaskSystem.js';

/** The browser host executes tasks through the existing terminal task system. */
export class TaskService extends AbstractTaskService {
	protected override createTerminalTaskSystem(output: IOutputChannel): TerminalTaskSystem {
		const background = this.background ? this._register(this.instantiationService.createInstance(TerminalInstanceService)) : undefined;
		return this.instantiationService.createInstance(TerminalTaskSystem, output, background);
	}
}

// An isolated folder has no window extension providers or terminal presentation.
export class BackgroundTaskService extends TaskService {
	protected override get background(): boolean { return true; }
}

// Debug and Testing resolve Tasks during startup. The constructor registers
// ${defaultBuildTask} before launch configuration resolution can use it.
registerSingleton(ITaskService, TaskService, InstantiationType.Eager);
