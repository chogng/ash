import { Schemas } from '../../../base/common/network.js';
import { remoteWindowsRoot, URI } from '../../../base/common/uri.js';
import { basename, extUri } from '../../../base/common/resources.js';
import { isMacintosh } from '../../../base/common/platform.js';
import type { Event } from '../../../base/common/event.js';
import { isNonEmptyString } from '../../../base/common/types.js';
import {
	createServiceIdentifier,
} from '../../instantiation/common/instantiation.js';
import { createSshRemoteAuthority, getProviderRemoteWorkspace, getRemoteWorkspacePath, isRemoteResource } from '../../remote/common/remote.js';
import { getRemoteAuthority } from '../../remote/common/remoteHosts.js';
import type { FolderLocationChangeReason, IResolvedFolderLocation } from './folderLocations.js';

/** Describes whether a workbench contains no project, one folder, or a workspace. */
export const enum WorkbenchState {
	EMPTY = 1,
	FOLDER,
	WORKSPACE,
}

/** Stable string projection used when exposing a Workbench state outside the workspace model. */
export type WorkbenchStateValue = 'empty' | 'folder' | 'workspace';

export function workbenchStateToString(state: WorkbenchState): WorkbenchStateValue {
	switch (state) {
		case WorkbenchState.EMPTY:
			return 'empty';
		case WorkbenchState.FOLDER:
			return 'folder';
		case WorkbenchState.WORKSPACE:
			return 'workspace';
	}
}

/** Identity shared by empty, single-folder, and multi-root workspaces. */
export interface IBaseWorkspaceIdentifier {
	readonly id: string;
}

/** Identifies an empty workbench window. */
export interface IEmptyWorkspaceIdentifier extends IBaseWorkspaceIdentifier {
	readonly remoteAuthority?: string;
}

/** Identifies a workbench opened on one folder. */
export interface ISingleFolderWorkspaceIdentifier
	extends IBaseWorkspaceIdentifier {
	readonly uri: URI;
	readonly sessionId?: string;
}

/** App Server resolves this folder through the Session's authorized directory. */
export function sessionWorkspaceFolderId(sessionId: string, path: string): string {
	return `session:${encodeURIComponent(sessionId)}:${encodeURIComponent(path)}`;
}

export function getWorkspaceFolderSessionDirectory(folder: IWorkspaceFolder): { readonly sessionId: string; readonly path: string; } | undefined {
	const encoded = /^session:([^:]+):/u.exec(folder.id)?.[1];
	if (!encoded || !getProviderRemoteWorkspace(folder.uri)) return undefined;
	try {
		const path = getRemoteWorkspacePath(folder.uri);
		const sessionId = decodeURIComponent(encoded);
		return isWorkspaceSessionId(sessionId) && sessionWorkspaceFolderId(sessionId, path) === folder.id ? { sessionId, path } : undefined;
	} catch {
		return undefined;
	}
}

function isWorkspaceSessionId(id: string): boolean {
	return id.length > 0 && id.length <= 256 && !/[\x00-\x1f\x7f]/u.test(id);
}

/** Identifies a workbench opened from a multi-root workspace file. */
export interface IWorkspaceIdentifier extends IBaseWorkspaceIdentifier {
	readonly configPath: URI;
	readonly remoteAuthority?: string;
}

/** Identifies the workspace, folder, or empty context hosted by one window. */
export type IAnyWorkspaceIdentifier =
	| IWorkspaceIdentifier
	| ISingleFolderWorkspaceIdentifier
	| IEmptyWorkspaceIdentifier;

/** A folder belonging to the current resolved workspace. */
export interface IWorkspaceFolderData {
	readonly uri: URI;
	readonly name: string;
	readonly index: number;
}

export interface IWorkspaceFolder extends IWorkspaceFolderData {
	readonly id: string;
}

/**
 * The resolved workspace visible to workbench contributions.
 *
 * Resource URIs are identities only. Filesystem access and workspace-boundary
 * authorization remain outside the renderer.
 */
export interface IWorkspace {
	readonly id: string;
	readonly folders: readonly IWorkspaceFolder[];
	readonly remoteAuthority?: string;
	readonly configuration?: URI;
	readonly name?: string;
	/** Present after a local single-folder location change. The folder list contains the active directory. */
	readonly folderLocation?: {
		readonly primary: URI;
		readonly reason: FolderLocationChangeReason;
		readonly alternate?: WorkspaceFolderLocationDetails;
	};
}

export type WorkspaceFolderLocationDetails = Omit<IResolvedFolderLocation, 'uri' | 'icon'>;

export function getWorkspacePrimaryFolderUri(workspace: IWorkspace): URI | undefined {
	return !workspace.configuration && workspace.folders.length === 1
		? workspace.folderLocation?.primary ?? workspace.folders[0]?.uri
		: undefined;
}

/** Converts a persisted workspace identity into its minimal resolved projection. */
export function workspaceFromIdentifier(identifier: IAnyWorkspaceIdentifier): IWorkspace {
	if (isWorkspaceIdentifier(identifier)) {
		return freezeWorkspace({
			id: identifier.id,
			folders: [],
			configuration: identifier.configPath,
			...(identifier.remoteAuthority ? { remoteAuthority: identifier.remoteAuthority } : {}),
			name: workspaceName(identifier.configPath),
		});
	}
	if (isSingleFolderWorkspaceIdentifier(identifier)) {
		return freezeWorkspace({
			id: identifier.id,
			folders: [{
				id: identifier.sessionId ? sessionWorkspaceFolderId(identifier.sessionId, getRemoteWorkspacePath(identifier.uri)) : identifier.id,
				uri: identifier.uri, name: resourceName(identifier.uri), index: 0,
			}],
		});
	}
	return freezeWorkspace({ id: identifier.id, folders: [], ...(identifier.remoteAuthority ? { remoteAuthority: identifier.remoteAuthority } : {}) });
}

/** One atomic replacement of the workspace hosted by a window. */
export interface IWorkspaceChangeEvent {
	readonly previous: IWorkspace;
	readonly workspace: IWorkspace;
}

export interface IWorkspaceFoldersChangeEvent {
	readonly added: readonly IWorkspaceFolder[];
	readonly removed: readonly IWorkspaceFolder[];
	readonly changed: readonly IWorkspaceFolder[];
}

/** Live workspace identity available to workbench contributions. */
export interface IWorkspaceContextService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeWorkspace: Event<IWorkspaceChangeEvent>;
	readonly onDidChangeWorkspaceFolders: Event<IWorkspaceFoldersChangeEvent>;
	readonly onDidChangeWorkbenchState: Event<WorkbenchState>;
	readonly onDidChangeWorkspaceName: Event<void>;
	getWorkspace(): IWorkspace;
	/** Resolves after the host has restored its initial workspace projection. */
	getCompleteWorkspace?(): Promise<IWorkspace>;
	getWorkbenchState(): WorkbenchState;
	getWorkspaceFolder(resource: URI): IWorkspaceFolder | null;
}

/** Resolves a resource to a slash-separated path beneath one workspace root. */
export function workspaceRelativePath(root: URI, resource: URI): string {
	root = extUri.normalizePath(root);
	resource = extUri.normalizePath(resource);
	if (
		(root.scheme !== 'file' && !isRemoteResource(root)) ||
		resource.scheme !== root.scheme ||
		root.authority.toLowerCase() !== resource.authority.toLowerCase()
	) {
		throw new Error('Resource must belong to the current workspace filesystem');
	}
	// POSIX URI roots retain decoded backslashes; explicit drive and UNC roots retain Windows compatibility.
	const windowsPath = usesWindowsPathSeparators(root);
	if (isRemoteResource(root) && !windowsPath && remoteWindowsRoot(resource)) {
		throw new Error('Resource is outside the current workspace folder');
	}
	const rootPath = (windowsPath ? root.path.replaceAll('\\', '/') : root.path).replace(/\/+$/, '');
	const resourcePath = (windowsPath ? resource.path.replaceAll('\\', '/') : resource.path).replace(/\/+$/, '');
	if (resourcePath.split('/').some(part => part === '..' || part === '.')) throw new Error('Resource is outside the current workspace folder');
	const ignoreCase = root.scheme === 'file' && (/^\/[A-Za-z]:\//.test(`${rootPath}/`) || isMacintosh);
	const comparedRoot = ignoreCase ? rootPath.toLowerCase() : rootPath;
	const comparedResource = ignoreCase ? resourcePath.toLowerCase() : resourcePath;
	if (comparedResource === comparedRoot) return '.';
	if (!comparedResource.startsWith(`${comparedRoot}/`)) {
		throw new Error('Resource is outside the current workspace folder');
	}
	return resourcePath.slice(rootPath.length + 1);
}

/** Recognizes workspace configuration paths accepted by the desktop host. */
export function hasWorkspaceFileExtension(path: string | URI): boolean {
	const value = (typeof path === 'string' ? path : path.path).toLowerCase();
	return value.endsWith('.ash-workspace') || value.endsWith('.code-workspace');
}

export const IWorkspaceContextService =
	createServiceIdentifier<IWorkspaceContextService>(
		'workspaceContextService',
	);

/** Fallback identity for a window whose durable empty-workspace ID is unknown. */
export const UNKNOWN_EMPTY_WINDOW_WORKSPACE: IEmptyWorkspaceIdentifier =
	Object.freeze({ id: 'empty-window' });

/** Returns whether a value identifies one folder. */
export function isSingleFolderWorkspaceIdentifier(
	value: unknown,
): value is ISingleFolderWorkspaceIdentifier {
	const candidate = value as Partial<ISingleFolderWorkspaceIdentifier> | null;
	return isNonEmptyString(candidate?.id) && candidate?.uri instanceof URI;
}

/** Returns whether a window is backed by a folder hosted through Remote. */
export function isRemoteWorkspaceIdentifier(value: unknown): value is ISingleFolderWorkspaceIdentifier {
	return isSingleFolderWorkspaceIdentifier(value) && isRemoteResource(value.uri);
}

/** Connection identity survives closing the folder in an SSH window. */
export function getWorkspaceRemoteAuthority(workspace: IAnyWorkspaceIdentifier | IWorkspace): string | undefined {
	if (isSingleFolderWorkspaceIdentifier(workspace)) return getRemoteAuthority(workspace.uri);
	if (isWorkspaceIdentifier(workspace)) return workspace.remoteAuthority ?? getRemoteAuthority(workspace.configPath);
	if ('folders' in workspace) {
		const folder = workspace.folders.find(folder => isRemoteResource(folder.uri));
		return workspace.remoteAuthority ?? (folder ? getRemoteAuthority(folder.uri) : undefined);
	}
	return isEmptyWorkspaceIdentifier(workspace) ? workspace.remoteAuthority : undefined;
}

/** Returns whether a value identifies a multi-root workspace file. */
export function isWorkspaceIdentifier(
	value: unknown,
): value is IWorkspaceIdentifier {
	const candidate = value as Partial<IWorkspaceIdentifier> | null;
	return isNonEmptyString(candidate?.id) &&
		candidate?.configPath instanceof URI;
}

/** Returns whether a value identifies an empty workbench. */
export function isEmptyWorkspaceIdentifier(
	value: unknown,
): value is IEmptyWorkspaceIdentifier {
	const candidate = value as Partial<IEmptyWorkspaceIdentifier> | null;
	return isNonEmptyString(candidate?.id) &&
		!isSingleFolderWorkspaceIdentifier(value) &&
		!isWorkspaceIdentifier(value);
}

/** Derives workbench state without storing a second workspace discriminator. */
export function workbenchStateFromWorkspaceIdentifier(
	workspace: IAnyWorkspaceIdentifier,
): WorkbenchState {
	if (isWorkspaceIdentifier(workspace)) {
		return WorkbenchState.WORKSPACE;
	}
	if (isSingleFolderWorkspaceIdentifier(workspace)) {
		return WorkbenchState.FOLDER;
	}
	return WorkbenchState.EMPTY;
}

/** Converts a workspace identity into an IPC-safe plain object. */
export function serializeWorkspaceIdentifier(
	workspace: IAnyWorkspaceIdentifier,
): unknown {
	if (isWorkspaceIdentifier(workspace)) {
		return {
			id: workspace.id,
			configPath: workspace.configPath.toString(),
			...(workspace.remoteAuthority ? { remoteAuthority: workspace.remoteAuthority } : {}),
		};
	}
	if (isSingleFolderWorkspaceIdentifier(workspace)) {
		return {
			id: workspace.id,
			uri: workspace.uri.toString(),
			...(workspace.sessionId ? { sessionId: workspace.sessionId } : {}),
		};
	}
	return { id: workspace.id, ...(workspace.remoteAuthority ? { remoteAuthority: workspace.remoteAuthority } : {}) };
}

/** Validates and revives a workspace identity received over IPC. */
export function parseWorkspaceIdentifier(
	value: unknown,
): IAnyWorkspaceIdentifier {
	const record = exactRecord(value);
	const id = nonEmptyString(record.id, 'workspace id');
	if ('configPath' in record) {
		requireExactKeys(record, record.remoteAuthority === undefined ? ['configPath', 'id'] : ['configPath', 'id', 'remoteAuthority']);
		return Object.freeze({
			id,
			configPath: workspaceConfigUri(record.configPath, 'workspace config path'),
			...(record.remoteAuthority === undefined ? {} : { remoteAuthority: parseRemoteAuthority(record.remoteAuthority) }),
		});
	}
	if ('uri' in record) {
		const uri = workspaceResourceUri(record.uri, 'workspace folder uri');
		const sessionId = record.sessionId === undefined ? undefined : nonEmptyString(record.sessionId, 'workspace session id');
		requireExactKeys(record, sessionId === undefined ? ['id', 'uri'] : ['id', 'sessionId', 'uri']);
		const runtime = sessionId ? getProviderRemoteWorkspace(uri) : undefined;
		if (sessionId && (!isWorkspaceSessionId(sessionId) || runtime?.providerId !== 'ash.dev-containers' || runtime.hostAuthority)) {
			throw new Error('Invalid container workspace session');
		}
		return Object.freeze({
			id,
			uri,
			...(sessionId ? { sessionId } : {}),
		});
	}
	requireExactKeys(record, record.remoteAuthority === undefined ? ['id'] : ['id', 'remoteAuthority']);
	const remoteAuthority = record.remoteAuthority === undefined ? undefined : parseRemoteAuthority(record.remoteAuthority);
	return id === UNKNOWN_EMPTY_WINDOW_WORKSPACE.id && remoteAuthority === undefined
		? UNKNOWN_EMPTY_WINDOW_WORKSPACE
		: Object.freeze({ id, ...(remoteAuthority ? { remoteAuthority } : {}) });
}

/** Derives workbench state from an already resolved workspace projection. */
export function workbenchStateFromWorkspace(workspace: IWorkspace): WorkbenchState {
	if (workspace.configuration) return WorkbenchState.WORKSPACE;
	if (workspace.folders.length === 1) return WorkbenchState.FOLDER;
	return WorkbenchState.EMPTY;
}

/** Converts a resolved workspace projection into an IPC-safe plain object. */
export function serializeWorkspace(workspace: IWorkspace): unknown {
	return {
		id: workspace.id,
		folders: workspace.folders.map(folder => ({
			id: folder.id,
			uri: folder.uri.toString(),
			name: folder.name,
			index: folder.index,
		})),
		...(workspace.configuration ? { configuration: workspace.configuration.toString() } : {}),
		...(workspace.name ? { name: workspace.name } : {}),
		...(workspace.remoteAuthority ? { remoteAuthority: workspace.remoteAuthority } : {}),
		...(workspace.folderLocation ? {
			folderLocation: { ...workspace.folderLocation, primary: workspace.folderLocation.primary.toString() },
		} : {}),
	};
}

/** Validates and revives a resolved workspace projection received over IPC. */
export function parseWorkspace(value: unknown): IWorkspace {
	const record = exactRecord(value);
	const expected = ['folders', 'id'];
	if ('configuration' in record) expected.push('configuration');
	if ('name' in record) expected.push('name');
	if ('remoteAuthority' in record) expected.push('remoteAuthority');
	if ('folderLocation' in record) expected.push('folderLocation');
	requireExactKeys(record, expected.sort());
	const id = nonEmptyString(record.id, 'workspace id');
	if (!Array.isArray(record.folders)) throw new Error('workspace folders must be an array');
	const folders = record.folders.map((value, index) => parseWorkspaceFolder(value, index));
	if (folders.length > 256) throw new Error('workspace folders must contain at most 256 entries');
	const identities = new Set<string>();
	for (const folder of folders) {
		const identity = folder.uri.toString();
		if (identities.has(identity)) throw new Error(`workspace folder URI is duplicated: ${identity}`);
		identities.add(identity);
	}
	const configuration = record.configuration === undefined
		? undefined
		: workspaceConfigUri(record.configuration, 'workspace configuration');
	const name = record.name === undefined ? undefined : nonEmptyString(record.name, 'workspace name');
	const remoteAuthority = record.remoteAuthority === undefined ? undefined : parseRemoteAuthority(record.remoteAuthority);
	const folderLocation = record.folderLocation === undefined ? undefined : parseWorkspaceFolderLocation(record.folderLocation, folders, configuration, remoteAuthority);
	return freezeWorkspace({
		id, folders,
		...(configuration ? { configuration } : {}),
		...(name ? { name } : {}),
		...(remoteAuthority ? { remoteAuthority } : {}),
		...(folderLocation ? { folderLocation } : {}),
	});
}

function parseWorkspaceFolderLocation(value: unknown, folders: readonly IWorkspaceFolder[], configuration: URI | undefined, remoteAuthority: string | undefined): NonNullable<IWorkspace['folderLocation']> {
	const record = exactRecord(value);
	requireExactKeys(record, record.alternate === undefined ? ['primary', 'reason'] : ['alternate', 'primary', 'reason']);
	const primary = workspaceResourceUri(record.primary, 'primary folder URI');
	if (configuration || remoteAuthority || folders.length !== 1 || folders[0]?.uri.scheme !== Schemas.file || primary.scheme !== Schemas.file ||
		(record.reason !== 'user' && record.reason !== 'programmatic') ||
		(primary.toString() === folders[0].uri.toString()) !== (record.alternate === undefined)) {
		throw new TypeError('Invalid workspace folder location');
	}
	return Object.freeze({
		primary,
		reason: record.reason,
		...(record.alternate === undefined ? {} : { alternate: parseWorkspaceFolderLocationDetails(record.alternate) }),
	});
}

/** Revives provider metadata carried with an accepted or requested location. */
export function parseWorkspaceFolderLocationDetails(value: unknown): WorkspaceFolderLocationDetails {
	const record = exactRecord(value);
	if (Object.keys(record).some(key => key !== 'label' && key !== 'providerId' && key !== 'builtIn' && key !== 'description' && key !== 'group') ||
		typeof record.label !== 'string' || !record.label || record.label.length > 32768 ||
		typeof record.providerId !== 'string' || !record.providerId || record.providerId.length > 1024 ||
		typeof record.builtIn !== 'boolean' ||
		(record.description !== undefined && (typeof record.description !== 'string' || record.description.length > 32768)) ||
		(record.group !== undefined && (typeof record.group !== 'string' || record.group.length > 1024))) {
		throw new TypeError('Invalid workspace folder location metadata');
	}
	return Object.freeze({
		label: record.label,
		providerId: record.providerId,
		builtIn: record.builtIn,
		...(record.description === undefined ? {} : { description: record.description }),
		...(record.group === undefined ? {} : { group: record.group }),
	});
}

function exactRecord(value: unknown): Record<string, unknown> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new Error('workspace identifier must be an object');
	}
	return value as Record<string, unknown>;
}

function requireExactKeys(
	value: Record<string, unknown>,
	expected: readonly string[],
): void {
	const actual = Object.keys(value).sort();
	if (
		actual.length !== expected.length ||
		actual.some((key, index) => key !== expected[index])
	) {
		throw new Error(
			`workspace identifier must contain exactly: ${expected.join(', ')}`,
		);
	}
}

function workspaceResourceUri(value: unknown, field: string): URI {
	if (typeof value !== 'string') {
		throw new Error(`${field} must be a string`);
	}
	const uri = URI.parse(value);
	if (uri.toEncodedComponents().authority.includes('@')) throw new TypeError('Workspace URIs must not contain credentials');
	if (uri.query || uri.fragment) {
		throw new Error(`${field} must not contain a query or fragment`);
	}
	if (uri.scheme === 'file') return extUri.normalizePath(uri);
	if (isRemoteResource(uri)) {
		getRemoteWorkspacePath(uri);
		return uri;
	}
	throw new Error(`${field} must use the file or ash-remote scheme`);
}

function workspaceConfigUri(value: unknown, field: string): URI {
	if (typeof value === 'string') {
		const resource = URI.parse(value);
		if (resource.scheme === Schemas.vscodeUserData && resource.path.startsWith('/workspaces/') && hasWorkspaceFileExtension(resource) && !resource.path.split('/').some(segment => segment === '.' || segment === '..') && !resource.authority && !resource.query && !resource.fragment) return resource;
	}
	const uri = workspaceResourceUri(value, field);
	if (uri.scheme !== 'file' && !(isRemoteResource(uri) && uri.authority.startsWith('ssh+') && hasWorkspaceFileExtension(uri))) throw new Error(`${field} must be a local or SSH workspace file`);
	return uri;
}

function nonEmptyString(value: unknown, field: string): string {
	if (!isNonEmptyString(value)) {
		throw new Error(`${field} must be a non-empty string`);
	}
	return value;
}

function parseWorkspaceFolder(value: unknown, expectedIndex: number): IWorkspaceFolder {
	const record = exactRecord(value);
	requireExactKeys(record, ['id', 'index', 'name', 'uri']);
	if (record.index !== expectedIndex) throw new Error('workspace folder indices must be contiguous and ordered');
	return Object.freeze({
		id: nonEmptyString(record.id, 'workspace folder id'),
		uri: workspaceResourceUri(record.uri, 'workspace folder URI'),
		name: nonEmptyString(record.name, 'workspace folder name'),
		index: expectedIndex,
	});
}

function freezeWorkspace(workspace: IWorkspace): IWorkspace {
	return Object.freeze({
		...workspace,
		folders: Object.freeze(workspace.folders.map(folder => Object.freeze({ ...folder }))),
	});
}

function workspaceName(configPath: URI): string {
	const name = resourceName(configPath);
	for (const extension of ['.ash-workspace', '.code-workspace']) {
		if (name.toLowerCase().endsWith(extension)) return name.slice(0, -extension.length) || name;
	}
	return name;
}

function resourceName(resource: URI): string {
	return basename(resource) || resource.authority || resource.toString();
}

function parseRemoteAuthority(value: unknown): string {
	const authority = nonEmptyString(value, 'Remote authority');
	if (!/^[a-z][a-z0-9-]{0,63}\+[^\s\u0000-\u001f\u007f]{1,1983}$/u.test(authority) || authority.startsWith('ssh+') && createSshRemoteAuthority(authority.slice(4)).authority !== authority) throw new Error('Invalid Remote authority');
	return authority;
}

/** Resolves one slash-separated protocol path beneath a workspace root. */
export function workspaceResourceFromPath(root: URI, path: string): URI | undefined {
	if (root.scheme !== 'file' && !isRemoteResource(root)) return undefined;
	const normalizedPath = usesWindowsPathSeparators(root) ? path.replaceAll('\\', '/') : path;
	const segments = normalizedPath.split('/');
	if (segments.length === 0 || segments.some(segment => segment.length === 0 || segment === '.' || segment === '..')) return undefined;
	return segments.reduce((resource, segment) => resource.joinPathSegment(segment), root);
}

function usesWindowsPathSeparators(resource: URI): boolean {
	const hasDrive = /^\/[A-Za-z]:[\/\\]/.test(resource.path);
	if (resource.scheme === Schemas.file) return hasDrive || resource.authority.length > 0;
	// Remote authorities identify the host; UNC server and share names are in the path.
	return remoteWindowsRoot(resource) !== undefined;
}
