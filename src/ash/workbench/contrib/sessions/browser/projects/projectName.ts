import { localize } from '../../../../../nls.js';

export const maxProjectNameLength = 200;

export function projectNameLabel(): string {
	return localize('projects.appearanceProject', 'Project name');
}

export function validateProjectName(name: string): string | undefined {
	return name && name.length <= maxProjectNameLength
		? undefined
		: localize('projects.invalidName', 'Enter a name with 1 to {0} characters.', maxProjectNameLength);
}
