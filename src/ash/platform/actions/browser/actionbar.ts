import { ActionBar, type ActionBarOptions } from '../../../base/browser/ui/actionbar/actionbar.js';
import type { IActionRunner } from '../../../base/common/actions.js';
import { Disposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { CommandsRegistry } from '../../commands/common/commands.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';

export interface IActionTelemetryOptions {
	readonly telemetrySource?: string;
	readonly telemetryService?: ITelemetryService;
}

/** Instance action IDs can contain resource names. Only registered commands are safe to report. */
export function logActionExecution(telemetryService: ITelemetryService, id: string, from: string): void {
	if (!CommandsRegistry.hasCommand(id)) return;
	telemetryService.publicLog2<{ id: string; from: string; }, {
		owner: 'ash';
		comment: 'Registered commands invoked from an action bar or menu.';
		id: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Command identifier.'; };
		from: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Action source.'; };
	}>('workbenchActionExecuted', { id, from });
}

/** Record registered commands before execution can dispose the originating control. */
export function trackActionExecution(runner: Pick<IActionRunner, 'onWillRun'>, options: IActionTelemetryOptions): IDisposable {
	const { telemetryService, telemetrySource } = options;
	if (!telemetryService || !telemetrySource) return Disposable.None;
	return runner.onWillRun(({ action }) => logActionExecution(telemetryService, action.id, telemetrySource));
}

export interface IWorkbenchActionBarOptions extends ActionBarOptions, IActionTelemetryOptions { }

export class WorkbenchActionBar extends ActionBar {
	constructor(container: HTMLElement, options: IWorkbenchActionBarOptions, @ITelemetryService telemetry: ITelemetryService) {
		super(container, {
			...options,
			actionViewItemOptions: { ...options.actionViewItemOptions, skipTelemetry: options.actionViewItemOptions?.skipTelemetry || !!options.telemetrySource },
		});
		this._register(trackActionExecution(this, { ...options, telemetryService: options.telemetryService ?? telemetry }));
	}
}
