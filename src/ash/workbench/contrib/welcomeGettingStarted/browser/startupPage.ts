import { AgentSessionsWelcomeInput } from '../../welcomeAgentSessions/browser/agentSessionsWelcomeInput.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { getAgentSessionsWelcomePrefillKey } from '../../chat/browser/actions/chatTransfer.js';
import { createGettingStartedInput } from './gettingStartedInput.js';

export const StartupEditorConfigurationKey = 'workbench.startupEditor';
export type StartupEditor = 'none' | 'welcomePage' | 'welcomePageInEmptyWorkbench' | 'agentSessionsWelcomePage';

export class StartupPageRunnerContribution extends Disposable {
	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IEditorService private readonly editorService: IEditorService,
		@IWorkspaceContextService private readonly workspaceContext: IWorkspaceContextService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		void this.openStartupEditor().catch(error => console.error('Could not open Welcome', error));
	}

	onWorkspaceRestored(): Promise<void> {
		return this.openStartupEditor();
	}

	private async openStartupEditor(): Promise<void> {
		const chatEnabled = !this.configurationService.getValue<boolean>(ChatAIDisabledSettingId);
		const handoffKey = getAgentSessionsWelcomePrefillKey(this.workspaceContext.getWorkspace());
		if (chatEnabled && handoffKey && this.storageService.get(handoffKey, StorageScope.APPLICATION)) {
			// A draft handoff owns the startup choice, including when the normal welcome page is disabled.
			if (!(this.editorService.activeEditor instanceof AgentSessionsWelcomeInput)) {
				await this.editorService.openEditor(new AgentSessionsWelcomeInput());
			}
			return;
		}
		const startupEditor = this.configurationService.getValue<StartupEditor>(StartupEditorConfigurationKey);
		if (startupEditor === 'none') return;
		if (startupEditor === 'welcomePageInEmptyWorkbench' && this.workspaceContext.getWorkbenchState() !== WorkbenchState.EMPTY) return;
		await this.editorService.openEditor(startupEditor === 'agentSessionsWelcomePage' && chatEnabled
			? new AgentSessionsWelcomeInput() : createGettingStartedInput(), { onlyWhenEmpty: true });
	}
}
