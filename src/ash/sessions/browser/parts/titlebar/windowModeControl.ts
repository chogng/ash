import './windowModeControl.css';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { onDidChangeLanguage, localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { autorun, type IObservable } from '../../../../base/common/observable.js';
import { OPEN_AGENT_WINDOW_MODE_COMMAND, type AgentWindowMode } from '../../../../workbench/services/sessions/common/agentWindowService.js';

/** Switches between Chat and Code in the Agent Window. */
export class WindowModeControl extends Disposable {
	constructor(
		container: HTMLElement,
		active: IObservable<AgentWindowMode>,
		@ICommandService commands: ICommandService,
		@IHoverService hovers: IHoverService,
	) {
		super();
		const modes = () => [
			{ id: 'chat', label: localize({ bundle: 'ash', key: 'windowMode.agents' }, 'Chat / Agents'), icon: Lxicon.chat },
			{ id: 'code', label: localize({ bundle: 'ash', key: 'windowMode.code' }, 'Code'), icon: Lxicon.code },
		] as const;
		const label = () => localize({ bundle: 'ash', key: 'windowMode.label' }, 'Chat and Code');
		const control = this._register(new SegmentedControl(container, {
			ariaLabel: label(),
			items: modes(),
			selectedId: active.get(),
			presentation: 'icon',
			hoverDelegate: hovers,
			onActivate: mode => {
				// Reactivating the current workspace also returns from one of its child pages.
				void commands.executeCommand(OPEN_AGENT_WINDOW_MODE_COMMAND, mode).catch(onUnexpectedError);
			},
		}));
		control.domNode.classList.add('ash-window-mode-control', 'ash-titlebar-interactive-region');
		this._register(onDidChangeLanguage(() => control.setLabels(label(), modes())));
		this._register(autorun(reader => control.setSelection(active.read(reader))));
	}
}
