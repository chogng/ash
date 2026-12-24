import { equalsIgnoreCase } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';

export interface IGitHubRemoteInfo {
	readonly owner: string;
	readonly repo: string;
}

const githubHosts = ['github.com', 'www.github.com'];

/** Resolves a Git remote against the caller's supported GitHub hosts. */
export function getGitHubRepositoryFromRemoteUrl(remoteUrl: string, supportedHosts: readonly string[] = githubHosts): IGitHubRemoteInfo | undefined {
	const value = remoteUrl.trim();
	const shorthand = /^([\w-]+@[^:/@]+):([^:]+)$/u.exec(value);
	const url = shorthand ? 'ssh://' + shorthand[1] + '/' + shorthand[2] : value;
	let remote;
	try {
		decodeURIComponent(url);
		remote = URI.parse(url, true);
	} catch {
		return undefined;
	}
	const ssh = equalsIgnoreCase(remote.scheme, 'ssh');
	if (!ssh && !equalsIgnoreCase(remote.scheme, 'http') && !equalsIgnoreCase(remote.scheme, 'https')) return undefined;
	const at = remote.authority.indexOf('@');
	if (at !== remote.authority.lastIndexOf('@')) return undefined;
	let host = remote.authority.slice(at + 1).replace(/:\d+$/u, '');
	if (ssh) {
		// SSH config aliases can qualify the host with an account name.
		host = host.replace(/^[\w-]+-/u, '').replace(/-[\w-]+$/u, '');
	}
	if (!host || !supportedHosts.some(candidate => equalsIgnoreCase(candidate.trim().replace(/:\d+$/u, ''), host))) return undefined;

	const path = remote.path.replace(/^\/+|\/+$/gu, '').replace(/\.git$/iu, '');
	const [owner, repo, extra] = path.split('/');
	return owner && repo && extra === undefined ? { owner, repo } : undefined;
}
