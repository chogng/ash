import type { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import type { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import type { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import type { IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';

/** Selects an existing workspace owner; catalog configuration is not changed here. */
export async function askForPromptSourceFolder(folders: readonly IWorkspaceFolder[], quickInput: IQuickInputService, notifications: INotificationService): Promise<URI | undefined> {
	if (folders.length === 0) {
		notifications.info(localize('prompt.create.openFolder', 'Open a workspace folder to create an Agent or Instruction definition.'));
		return undefined;
	}
	if (folders.length === 1) { return folders[0].uri; }
	const selected = await quickInput.pick(folders.map(folder => ({ label: folder.name, description: folder.uri.toString(), folder })), {
		placeHolder: localize('prompt.create.folder', 'Select the workspace folder for this definition'),
	});
	return selected?.folder.uri;
}
