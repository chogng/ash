import { VSBuffer } from '../../../../base/common/buffer.js';
import { createZip } from '../../../../base/common/zip.js';
import { localize } from '../../../../nls.js';

export type ImportFile = Pick<File, 'name' | 'webkitRelativePath' | 'size' | 'arrayBuffer'>;

const maxPluginFiles = 10_000;
const folderLimit = () => new Error(localize('customize.pluginFolderLimit', 'Plugin folders support up to 10,000 files, 16 MB per file and 64 MB total when packaged.'));

/** Directory readers return batches. Keep the path relative to the dropped root just like a folder picker. */
export async function readDroppedFolder(root: FileSystemDirectoryEntry, signal: AbortSignal): Promise<ImportFile[]> {
	const files: ImportFile[] = [];
	const visit = async (directory: FileSystemDirectoryEntry, prefix: string): Promise<void> => {
		const reader = directory.createReader();
		while (true) {
			signal.throwIfAborted();
			const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
			if (!batch.length) { return; }
			for (const entry of batch) {
				signal.throwIfAborted();
				if (entry.name.toLowerCase() === '.git') { continue; }
				const path = prefix + '/' + entry.name;
				if (entry.isDirectory) {
					await visit(entry as FileSystemDirectoryEntry, path);
				} else if (entry.isFile) {
					if (files.length >= maxPluginFiles) { throw folderLimit(); }
					const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
					files.push({ name: file.name, webkitRelativePath: path, size: file.size, arrayBuffer: () => file.arrayBuffer() });
				}
			}
		}
	};
	await visit(root, root.name);
	return files;
}

/** Only root manifests identify the selected folder. A plugin may bundle nested skills. */
export function identifyImportFolder(selected: readonly ImportFile[]) {
	const name = selected[0]?.webkitRelativePath.split('/')[0];
	const prefix = name + '/';
	if (!name || selected.some(file => !file.webkitRelativePath.startsWith(prefix))) {
		throw new Error(localize('customize.invalidFolder', 'Choose one plugin or skill folder.'));
	}
	const files = selected.filter(file => !file.webkitRelativePath.slice(prefix.length).split('/').some(part => part.toLowerCase() === '.git'));
	const paths = new Set(files.map(file => file.webkitRelativePath.slice(prefix.length)));
	const plugin = paths.has('plugin.json');
	const skill = paths.has('SKILL.md');
	if (plugin && skill) {
		throw new Error(localize('customize.ambiguousFolder', 'This folder contains both a plugin and a skill at its root. Choose a folder with only one root manifest.'));
	}
	if (!plugin && !skill) {
		const manifest = ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json'].find(path => paths.has(path));
		if (manifest) {
			throw new Error(localize('customize.unsupportedPluginFolder', 'Ash cannot install this plugin format ({0}) directly. If it includes skills, import each folder containing SKILL.md separately.', manifest));
		}
		throw new Error(localize('customize.missingManifest', 'Choose a folder with plugin.json or SKILL.md at its root.'));
	}
	return { name, files, kind: plugin ? 'plugin' as const : 'skill' as const };
}

/** Reuse the offline installer without requiring a workspace or exposing a local path. */
export async function packPluginFolder(folder: ReturnType<typeof identifyImportFolder>, signal: AbortSignal): Promise<File> {
	const entries: { path: string; contents: VSBuffer; }[] = [];
	let size = 0;
	for (const file of folder.files) {
		signal.throwIfAborted();
		size += file.size;
		if (folder.files.length > maxPluginFiles || file.size > 16 * 1024 * 1024 || size > 64 * 1024 * 1024) {
			throw folderLimit();
		}
		const path = file.webkitRelativePath.slice(folder.name.length + 1);
		entries.push({ path, contents: VSBuffer.wrap(new Uint8Array(await file.arrayBuffer())) });
	}
	signal.throwIfAborted();
	return new File([createZip(entries).buffer], folder.name + '.zip', { type: 'application/zip' });
}
