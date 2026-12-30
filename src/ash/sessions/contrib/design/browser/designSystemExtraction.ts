import { isNative } from '../../../../base/common/platform.js';
import { basename } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IChatAttachmentResolveService } from '../../../../workbench/contrib/chat/browser/attachments/chatAttachmentResolveService.js';
import { markLocalAttachment } from '../../../../workbench/contrib/chat/common/attachments/chatVariableEntries.js';
import type { SettingsSectionContext } from '../../../../workbench/contrib/preferences/browser/settingsTree.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { writeNewChatDraftState } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { captureChatDraft, type ChatContextAttachment } from '../../../../workbench/services/chat/common/chatContextService.js';
import { sessionDraftInputId, SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { IDesignSystemContextService } from '../../canvasEditor/browser/designSystemContext.js';

const extensions = ['css', 'scss', 'sass', 'less', 'json', 'ts', 'tsx', 'js', 'jsx', 'vue', 'svelte', 'html', 'md', 'yaml', 'yml'];

async function pickSources(services: IInstantiationService, signal?: AbortSignal): Promise<ChatContextAttachment[]> {
	const project = localize('sessions.design.projectFolder', 'Project folder');
	const sources = localize('sessions.design.sourceFiles', 'Design source files');
	const title = localize('sessions.design.extractSource', 'Choose the source for the design system');
	const choice = isNative ? await services.get(IQuickInputService).pick([
		{ label: project, folder: true }, { label: sources, folder: false },
	], { placeHolder: title, sortByLabel: false }) : { folder: false };
	if (!choice || signal?.aborted) return [];
	const { folder } = choice;
	const selected = await services.get(IFileDialogService).showOpenDialog({
		title, canSelectFiles: !folder, canSelectFolders: folder, canSelectMany: !folder, availableFileSystems: ['file'],
		filters: folder ? undefined : [{ name: sources, extensions }],
	});
	if (!selected?.length || signal?.aborted) return [];
	if (selected.length > 24) throw new Error(localize('sessions.design.sourceLimit', 'Select up to 24 files.'));
	const result: ChatContextAttachment[] = [];
	let remaining = 512 * 1024;
	for (const resource of selected) {
		signal?.throwIfAborted();
		if (isNative) {
			const source = markLocalAttachment(await services.get(IChatAttachmentResolveService).resolveResourceAttachContext(resource, folder, signal));
			if (folder && !source.localAttachment) throw new Error(localize('sessions.design.localFolder', 'Choose a local project folder.'));
			result.push(source);
		} else {
			// Browser file handles are private to the client. Send only explicitly selected text snapshots.
			const { bytes } = await services.get(IFileService).readFileBytes(resource, { size: remaining + 1 });
			remaining -= bytes.byteLength;
			const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
			if (remaining < 0 || !content.trim() || content.includes('\0')) throw new Error(localize('sessions.design.textSources', 'Choose nonempty UTF-8 text files up to 512 KB in total.'));
			const name = basename(resource);
			result.push({ id: generateUuid(), kind: 'file', name, resolve: async () => ({ name, content }) });
		}
	}
	return result;
}

/** Create an unsent, independent Design draft. The normal attachment pipeline grants access only on submission. */
export async function extractDesignSystem(services: IInstantiationService, signal?: AbortSignal, runAfterClose?: SettingsSectionContext['runAfterClose']): Promise<void> {
	const config = services.get(IConfigurationService);
	const enabled = () => !config.getValue<boolean>(ChatAIDisabledSettingId);
	if (!enabled()) return;
	const files = await pickSources(services, signal);
	if (!files.length || signal?.aborted) return;
	const prompt = localize('sessions.design.extractPrompt', 'Extract a reusable design system from the attached sources. Inspect the theme definitions and representative components. Preserve the actual colors, themes, text styles, spacing and radii. Include usage notes and cite the files used. Submit a design system for review without changing the project or creating a canvas.');
	const input = await captureChatDraft(prompt, files);
	if (signal?.aborted) return;
	const view = services.get(ISessionsService);
	const sessions = services.get(ISessionsManagementService);
	const commands = services.get(ICommandService);
	const storage = services.get(IStorageService);
	const context = services.get(IDesignSystemContextService);
	const open = async () => {
		if (!enabled()) return;
		const draft = sessions.createNewSession('', { type: 'current' }, LOCAL_AGENT_HOST_PROVIDER_ID, false, undefined, { mode: 'chat' }).composer!;
		const draftId = draft.untitledSessionId;
		try {
			if (!sessions.setUntitledSessionCreationKind(draftId, 'design')) throw new Error(localize('sessions.design.extractionFailed', 'Could not start a Design chat.'));
			// Extracting a new system must not share an unrelated personal default.
			context.select({ kind: 'design', draftId }, []);
			writeNewChatDraftState(storage, input, sessionDraftInputId(draft));
		} catch (error) {
			sessions.discardUntitledSession(draftId, { onlyIfParked: true });
			throw error;
		}
		await view.openUntitledSession(draftId);
		if (!CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND)) await commands.executeCommand('sessions.open.chat');
	};
	if (runAfterClose) await runAfterClose(open, false);
	else await open();
}
