import { isAbsolute, parse, resolve } from 'node:path';
import { type BrowserWindow, dialog } from 'electron/main';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { isUUID } from '../../../base/common/uuid.js';
import { localize } from '../../../nls.js';
import type { ArtifactFilesChannel } from './artifactFilesChannel.js';
import { saveProject, listProjects, projectDirectory } from './artifactProjectStore.js';

export class ArtifactProjectsChannel implements IServerChannel<string> {
	constructor(private readonly files: ArtifactFilesChannel, private readonly owner: (context: string) => BrowserWindow | undefined) { }

	listen(): never { throw new Error('Unsupported project event'); }

	async call<T>(context: string, command: string, value?: unknown): Promise<T> {
		const parent = this.owner(context);
		if (!parent || parent.isDestroyed()) throw new Error('Library unavailable');
		if (command === 'list' && value === undefined) return await this.files.withDirectory(listProjects) as T;
		if (command === 'directory' && typeof value === 'string' && isUUID(value)) return await this.files.withDirectory(root => projectDirectory(root, value)) as T;
		if ((command === 'link' || command === 'copy') && typeof value === 'string' && isAbsolute(value) && !/[\u0000-\u001f]/u.test(value)) {
			const source = resolve(value);
			if (source === parse(source).root || source.startsWith('\\\\')) throw new TypeError('Expected a local project folder');
			// The renderer projects the active session folder, which can differ from the host workspace.
			// Confirm the exact source in Main instead of accepting a renderer-supplied read grant.
			const result = await dialog.showMessageBox(parent, {
				type: 'question', defaultId: 0, cancelId: 0,
				message: command === 'link' ? localize({ bundle: 'ash.sessions', key: 'sessions.projects.linkPrompt' }, 'Link this folder to Artifacts?') : localize({ bundle: 'ash.sessions', key: 'sessions.projects.savePrompt' }, 'Save a copy of this folder in Artifacts?'),
				detail: command === 'link' ? localize({ bundle: 'ash.sessions', key: 'sessions.projects.linkDetail' }, '{0}\n\nEdits will affect the original files. The folder must remain available.', source) : localize({ bundle: 'ash.sessions', key: 'sessions.projects.saveDetail' }, '{0}\n\nOnly saved files are copied. The copy keeps .vscode/tasks.json and excludes other hidden files and common dependency and build folders. Check the folder for sensitive content.', source),
				buttons: [
					localize({ bundle: 'ash.sessions', key: 'sessions.projects.cancelRun' }, 'Cancel'),
					command === 'link' ? localize({ bundle: 'ash.sessions', key: 'sessions.projects.link' }, 'Link to Artifacts') : localize({ bundle: 'ash.sessions', key: 'sessions.projects.copy' }, 'Save Independent Copy in Artifacts'),
				],
			});
			if (result.response !== 1 || this.owner(context) !== parent) return false as T;
			await this.files.withDirectory(root => saveProject(root, source, command));
			return true as T;
		}
		throw new TypeError('Invalid project request');
	}
}
