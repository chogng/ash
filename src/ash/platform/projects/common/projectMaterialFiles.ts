import { localize } from '../../../nls.js';
import { StringSHA1 } from '../../../base/common/hash.js';
import { isValidBasename } from '../../../base/common/extpath.js';
import { posix, win32 } from '../../../base/common/path.js';
import { isWindows } from '../../../base/common/platform.js';
import { URI } from '../../../base/common/uri.js';
import { isRecord } from '../../../base/common/types.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../configuration/common/configurationRegistry.js';
import { Registry } from '../../registry/common/platform.js';

export const projectMaterialFilesLocation = 'sessions.projects.localFilesLocation';
export const projectMaterialFilesChannel = 'projectMaterialFiles';
export const projectMaterialFilesScheme = 'ash-project-file';

export const projectMaterialFilesSetting = {
	get title(): string { return localize('projects.localFilesTitle', 'Project file copies'); },
	get description(): string {
		return localize('projects.localFilesDescription', 'Stores local copies of files Ash downloads from project sources, such as PDFs and other documents from ChatGPT projects.');
	},
} as const;

// The authority identifies editor resources and recovery drafts across directory changes.
export type ProjectMaterialFilesConfiguration = string | { readonly path: string; readonly authority: string; };

export interface ProjectMaterialFilesDirectory {
	readonly root: URI;
	readonly authority: string;
}

export type ProjectMaterialFilesRelocationResult =
	| { readonly kind: 'unchanged' | 'conflict' | 'sourceChanged'; }
	| { readonly kind: 'moved'; readonly path: string; readonly cleanupComplete: boolean; };

const materialKeyPattern = /^[a-f0-9]{40}$/u;
const utf8 = new TextEncoder();

export function isProjectMaterialFilesKey(value: string): boolean {
	return materialKeyPattern.test(value);
}

export function isProjectMaterialFilename(value: string): boolean {
	return isValidBasename(value, true) && utf8.encode(value).byteLength <= 200;
}

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration<ProjectMaterialFilesConfiguration>({
	key: projectMaterialFilesLocation,
	defaultValue: '',
	scope: ConfigurationScope.APPLICATION_MACHINE,
	parse(value: unknown): ProjectMaterialFilesConfiguration {
		if (value === '' || isAbsoluteDirectoryPath(value)) return value;
		if (isRecord(value) && Object.keys(value).length === 2 && isAbsoluteDirectoryPath(value.path)
			&& typeof value.authority === 'string' && isProjectMaterialFilesKey(value.authority)) {
			return { path: value.path, authority: value.authority };
		}
		throw new TypeError('Expected an absolute local folder path');
	},
});

function isAbsoluteDirectoryPath(value: unknown): value is string {
	return typeof value === 'string' && !value.includes('\0') && (isWindows ? win32 : posix).isAbsolute(value);
}

export function resolveProjectMaterialFilesDirectory(profile: URI, configured: ProjectMaterialFilesConfiguration | undefined): ProjectMaterialFilesDirectory {
	if (configured && typeof configured !== 'string') return { root: URI.file(configured.path), authority: configured.authority };
	const root = configured ? URI.file(configured) : URI.joinPath(profile, 'Project Files');
	return { root, authority: projectMaterialFilesKey(root.fsPath) };
}

export function projectMaterialFilesKey(...identity: string[]): string {
	const hash = new StringSHA1();
	hash.update(JSON.stringify(identity));
	return hash.digest();
}
