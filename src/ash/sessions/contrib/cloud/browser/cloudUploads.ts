import { localize } from '../../../../nls.js';

export const siteName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const maxUpload = 64 * 1024 * 1024;

export function checkUploadSize(files: readonly File[]) {
	if (files.length > 2048 || files.reduce((sum, file) => sum + file.size, 0) > maxUpload) {
		throw new Error(localize('sessions.cloud.size', 'Choose up to 2,048 files totaling at most 64 MiB.'));
	}
}

/** Resolve the exact files shown in the confirmation before creating a request. */
export function collectSiteFiles(files: readonly File[], folder: boolean): ReadonlyMap<string, File> {
	const included = new Map<string, File>();
	for (const file of files) {
		const path = folder ? file.webkitRelativePath.split('/').slice(1).join('/') : 'index.html';
		if (path.split('/').some(part => !part || part.startsWith('.') || part === 'node_modules')) continue;
		if (/[\\":?#\x00-\x1f]/u.test(path) || included.has(path)) throw new Error(localize('sessions.cloud.invalidPath', 'Unsupported site path: {0}', path));
		included.set(path, file);
	}
	checkUploadSize([...included.values()]);
	const index = included.get('index.html');
	if (!index || !index.size) throw new Error(localize('sessions.cloud.noIndex', 'Select a folder with a nonempty index.html at its root.'));
	return included;
}
