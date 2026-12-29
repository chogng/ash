import { localize } from '../../../../nls.js';

export interface LibraryFolder {
	readonly id: string;
	readonly name: string;
}

export function requireFolder<T extends LibraryFolder>(folders: readonly T[], id: string): T {
	const folder = folders.find(item => item.id === id);
	if (!folder) throw new Error(localize('sessions.library.folderMissing', 'This folder no longer exists.'));
	return folder;
}

/** Check names against the latest catalog, including changes made in another window. */
export function validateFolderName(folders: readonly LibraryFolder[], name: string, exceptId?: string): string {
	name = name.trim();
	if (!name || name.length > 200 || /[\r\n\u0000]/u.test(name)) {
		throw new Error(localize('sessions.library.invalidFolderName', 'Enter a name of up to 200 characters.'));
	}
	const lower = name.toLocaleLowerCase();
	const existing = folders.find(folder => folder.id !== exceptId && folder.name.toLocaleLowerCase() === lower);
	if (existing) throw new Error(localize('sessions.library.folderExists', 'A folder named “{0}” already exists.', existing.name));
	return name;
}
