import { equalsIgnoreCase } from '../../../base/common/strings.js';
import { URI } from '../../../base/common/uri.js';

export type GitHubLinkTarget =
	| { readonly kind: 'repository'; readonly owner: string; readonly repo: string; }
	| { readonly kind: 'issue' | 'pullRequest'; readonly owner: string; readonly repo: string; readonly number: number; };

/** Parses GitHub resource paths after the caller has selected the host. */
export function parseGitHubLinkTarget(resource: URI): GitHubLinkTarget | undefined {
	return resource.scheme.toLowerCase() === 'https' && !resource.authority.includes('@') ? parseGitHubLinkPath(resource.path) : undefined;
}

/** The resource identity is the path within the selected GitHub host. */
export function parseGitHubLinkPath(path: string): GitHubLinkTarget | undefined {
	const match = /^\/([\w.-]+)\/([\w.-]+)(?:\/(issues|pull)\/([1-9]\d*))?\/?$/u.exec(path);
	if (!match) return undefined;
	const [, owner, repo, section, index] = match;
	if (!section) return { kind: 'repository', owner, repo };
	const number = Number(index);
	return Number.isSafeInteger(number) ? { kind: section === 'issues' ? 'issue' : 'pullRequest', owner, repo, number } : undefined;
}

export type IGitHubRemoteInfo = Pick<GitHubLinkTarget, 'owner' | 'repo'>;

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
