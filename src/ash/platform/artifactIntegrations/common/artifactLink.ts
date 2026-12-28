import { URI } from '../../../base/common/uri.js';
import { isUUID } from '../../../base/common/uuid.js';
import { parseWorkspaceIdentifier, type IAnyWorkspaceIdentifier } from '../../workspace/common/workspace.js';

export type ArtifactIdentity = { readonly type: 'canvas' | 'sheet' | 'data' | 'docs'; readonly id: string; };

export interface ArtifactLink {
	readonly identity: ArtifactIdentity;
	readonly workspace: IAnyWorkspaceIdentifier;
	readonly slide?: string;
}

export function parseArtifactKey(key: string): ArtifactIdentity | undefined {
	const [type, id, extra] = key.split(':');
	if (extra === undefined && type === 'docs' && (isUUID(id) || /^[a-f0-9]{64}$/u.test(id))) return { type, id };
	return extra === undefined && (type === 'canvas' || type === 'sheet' || type === 'data') && isUUID(id) ? { type, id } : undefined;
}

export function isArtifactLink(resource: URI): boolean {
	return resource.scheme === 'ash' && resource.authority === 'artifact';
}

/** Validates the link before it can select a workspace or address a saved artifact. */
export function parseArtifactLink(resource: URI): ArtifactLink | undefined {
	if (!isArtifactLink(resource) || resource.fragment || resource.query.length > 32768) return undefined;
	try {
		const path = /^\/open\/(canvas|sheet|data|docs)\/([^/]+)$/u.exec(resource.path);
		const identity = path && parseArtifactKey(`${path[1]}:${path[2]}`);
		if (!identity) return undefined;
		const query = new URLSearchParams(resource.toEncodedComponents().query);
		const id = query.get('workspace');
		if (!id || /^(?:%7b|\{)/iu.test(id)) return undefined;
		const keys = [...query.keys()];
		if (new Set(keys).size !== keys.length || keys.some(key => !['workspace', 'folder', 'config', 'remote', 'slide'].includes(key))) return undefined;
		const slide = query.get('slide');
		if (slide !== null && (identity.type !== 'canvas' || !isUUID(slide))) return undefined;
		const folder = query.get('folder');
		const config = query.get('config');
		const remote = query.get('remote');
		if (folder !== null && (config !== null || remote !== null)) return undefined;
		const workspace = {
			id,
			...(folder === null ? {} : { uri: folder }),
			...(config === null ? {} : { configPath: config }),
			...(remote === null ? {} : { remoteAuthority: remote }),
		};
		return { identity, workspace: parseWorkspaceIdentifier(workspace), ...(slide ? { slide } : {}) };
	} catch {
		return undefined;
	}
}
