import { SubmenuAction } from '../../../../../base/common/actions.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { approvalModeDefinition, approvalModeDefinitions, type ApprovalMode } from '../../../../../platform/agentHost/common/approvalModes.js';
import type { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { chatInputStateChanges } from '../../../chat/browser/widget/input/chatInput.js';
import { approvalModeIcons, type PermissionMenuProvider } from '../../../chat/browser/widget/input/permissionPickerActionItem.js';
import type { ChatWidgetModel } from './chatWidgetModel.js';

function label(mode: ApprovalMode): string {
	const { key, text } = approvalModeDefinition(mode).label;
	return localize(key, text);
}

/** Both the Add submenu and the dedicated picker follow the owning conversation. */
export class SessionPermissionMode extends Disposable implements PermissionMenuProvider {
	readonly onDidChange: PermissionMenuProvider['onDidChange'];

	constructor(
		private readonly model: ChatWidgetModel,
		private readonly commands: ICommandService,
	) {
		super();
		this.onDidChange = chatInputStateChanges(model);
	}

	get indicator() {
		const { available, enabled, mode, defaultMode } = this.model.permissionModeState;
		if (!available || !mode) return undefined;
		const current = label(mode);
		return {
			label: current, enabled,
			icon: approvalModeIcons[mode],
			description: localize('sessions.chat.permission.label', 'Permissions: {0}', current),
			warning: approvalModeDefinition(mode).requiresConfirmation
				|| (mode === 'auto' && defaultMode !== undefined && defaultMode !== 'auto'),
		};
	}

	getMenu(): SubmenuAction | undefined {
		const { available, enabled, mode } = this.model.permissionModeState;
		if (!available || !approvalModeDefinitions.length) return undefined;
		const generation = this.model.composerGeneration;
		return Object.assign(new SubmenuAction('sessions.chat.permissions', localize('sessions.chat.permission.mode', 'Permission mode'),
			approvalModeDefinitions.map(({ id, description }) => ({
				id: `sessions.chat.permission.${id}`, label: label(id),
				tooltip: '', menuDescription: localize(description.key, description.text),
				enabled, checked: id === mode,
				run: () => this.select(id, generation),
			})), Lxicon.lock, undefined, enabled), { menuHint: mode && label(mode) });
	}

	private async select(mode: ApprovalMode, generation: number): Promise<void> {
		if (this.isDisposed || this.model.composerGeneration !== generation) return;
		const state = this.model.permissionModeState;
		if (!state.available || !state.enabled) return;
		await this.commands.executeCommand(`sessions.chat.permission.${mode}`, this.model);
	}
}
