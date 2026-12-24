import type { WorkbenchDialogHost } from '../../workbench/browser/parts/dialogs/dialog.js';
import { BrowserDialogHandler } from '../../workbench/browser/parts/dialogs/dialogHandler.js';
import { DialogResult, type DialogRequest, type IDialogHandler, type IDialogOutcome } from '../../platform/dialogs/common/dialogs.js';
import { h } from '../../base/browser/dom.js';
import { localize } from '../../nls.js';
import type { IDirectoryPermissionRequestService } from '../../platform/workspace/common/workspaceTrust.js';

interface SessionFolderTrustRequest {
	readonly paths: readonly string[];
	readonly remoteHostLabel?: string;
}

export function createSessionFolderTrustRequestService(
	container: HTMLElement,
	showPrompt: (load: () => Promise<DialogRequest>, handler: IDialogHandler, signal?: AbortSignal) => Promise<IDialogOutcome>,
	hostService?: WorkbenchDialogHost,
): IDirectoryPermissionRequestService & {
	confirmFoldersTrust(request: SessionFolderTrustRequest, signal?: AbortSignal): Promise<boolean>;
} {
	const confirmFoldersTrust = async (request: SessionFolderTrustRequest, signal?: AbortSignal): Promise<boolean> => {
		const document = container.ownerDocument;
		const multiple = request.paths.length > 1;
		const detail = h(document, 'div', { className: 'ash-sessions-directory-permission-detail' });
		const explanation = h(document, 'div');
		explanation.textContent = multiple ? localize(
			'sessions.workspace.trustFoldersDetail',
			'Trust allows Agents to read and edit files, run commands, and load project instructions and integrations in these folders. Continue only if you trust every folder listed.',
		) : localize(
			'sessions.workspace.trustDetail',
			'Trust allows Agents to read and edit files, run commands, and load project instructions and integrations in this folder.',
		);
		detail.append(explanation);
		if (request.remoteHostLabel) {
			const host = h(document, 'div');
			host.textContent = localize('sessions.workspace.remoteTrustHost', 'Remote environment: {0}', request.remoteHostLabel);
			detail.append(host);
		}
		const paths = request.paths.map(path => h(document, 'div', {
			className: 'ash-dialog-resource',
			attributes: multiple ? { role: 'listitem' } : undefined,
		}, path));
		if (multiple) {
			detail.append(h(document, 'div', {
				className: 'ash-sessions-directory-permission-detail',
				attributes: { role: 'list' },
			}, ...paths));
		} else {
			detail.append(...paths);
		}
		const handler = new BrowserDialogHandler(container, {
			messageAsTitle: true,
			layout: 'form',
			extraClasses: ['ash-sessions-directory-permission-dialog'],
			detailElement: detail,
			disableCloseButton: true,
			disableDefaultAction: true,
			focusCancelButton: true,
		}, hostService);
		const outcome = await showPrompt(async () => ({
			kind: 'confirmation',
			message: multiple ? localize('sessions.workspace.trustFoldersQuestion', 'Trust these folders?')
				: localize('sessions.workspace.trustQuestion', 'Trust this workspace?'),
			primaryButton: multiple ? localize('sessions.workspace.trustFolders', 'Trust Folders')
				: localize('sessions.workspace.trustAndOpen', 'Trust and Open'),
		}), handler, signal);
		return outcome.button === DialogResult.Primary;
	};
	return {
		requiresDevelopmentTrust: true,
		confirmFoldersTrust,
		async requestDirectoryPermissions(request, signal) {
			return await confirmFoldersTrust({ paths: [request.path], remoteHostLabel: request.remoteHostLabel }, signal) ? 'development' : 'cancel';
		},
	};
}
