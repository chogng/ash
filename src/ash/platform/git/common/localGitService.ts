import type { CancellationToken } from '../../../base/common/cancellation.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

export const ILocalGitService = createDecorator<ILocalGitService>('localGitService');

export interface GitRepositoryContext {
	readonly id: string;
	readonly label: string;
	readonly path: string;
	readonly rootPath: string;
	readonly head: { readonly type: string; readonly name: string; readonly objectId?: string; readonly upstream?: { readonly name: string; readonly ahead: number; readonly behind: number; }; };
	/** Target recorded by the owning Thread for a detached managed checkout. */
	readonly targetBranch?: string;
	readonly remotes: readonly { readonly name: string; readonly identity?: { readonly provider: string; readonly host: string; readonly owner: string; readonly repository: string; }; }[];
}

export type GitSessionComparison = { readonly kind: 'branches'; } | { readonly kind: 'uncommitted'; }
	| { readonly kind: 'branch'; readonly baseRef: string; };

export type GitSessionComparisonContent = { readonly kind: 'text'; readonly text: string; } | { readonly kind: 'binary' | 'missing'; };

export interface GitComparisonFile {
	/** Display URI discriminator only. Never used to decide that two snapshots are equal. */
	readonly revision?: number;
	/** Zero-based, half-open ranges pinned to this immutable pair of texts. */
	readonly alignment?: { readonly spans: readonly (readonly [number, number, number, number])[]; readonly trimCompatible: boolean; };
	readonly patch?: string;
	readonly path: string;
	readonly originalPath: string | null;
	readonly original: GitSessionComparisonContent;
	readonly modified: GitSessionComparisonContent;
	readonly omission?: 'fileSizeLimit' | 'comparisonSizeLimit';
}

export interface GitComparisonBranch {
	readonly name: string;
	readonly objectId: string;
	readonly remote: boolean;
}

export type GitSessionComparisonSnapshot =
	| { readonly kind: 'branches'; readonly references: readonly GitComparisonBranch[]; readonly defaultRef: string | null; }
	| { readonly kind: 'changes'; readonly files: readonly GitComparisonFile[]; };

export type GitWorktreeChangesSnapshot = { readonly kind: 'summary'; readonly files: number; }
	| { readonly kind: 'diff'; readonly files: readonly GitComparisonFile[]; };

interface GitWorktreeIdentity {
	readonly repositoryId: string;
	readonly head: string;
}

export interface GitWorktreeEditStatus extends GitWorktreeIdentity {
	readonly changedPaths: readonly string[];
}

export interface GitWorktreeEditSnapshot extends GitWorktreeIdentity {
	readonly unsupportedPaths: readonly string[];
	readonly files: readonly {
		readonly path: string;
		readonly originalPath: string | null;
		/** Null denotes an absent file. An omitted comparison has no usable sides. */
		readonly original: Uint8Array | null;
		readonly modified: Uint8Array | null;
		readonly omitted: boolean;
	}[];
}

export type GitWorktreeWatchEvent = 'ready' | 'changed' | 'unavailable';

/** Host Git operations for App workflows, independent of the optional SCM extension. */
export interface ILocalGitService {
	readonly _serviceBrand: undefined;
	/** Ready checkouts for a trusted source path, or for the connection's workspace repositories. */
	listWorktrees(token: CancellationToken, sourcePath?: string): Promise<readonly { readonly label: string; readonly path: string; readonly sourcePath: string; }[]>;
	/** The initial and reconnected ready events follow registration on the Git host. */
	watchWorktrees?(sourcePath: string, listener: (event: GitWorktreeWatchEvent) => void): IDisposable;
	/** Read-only repository metadata for this Session's execution directory. Returns an empty list when inspection is not authorized. */
	readRepositoryContexts(directory: { readonly sessionId: string; readonly path: string; }, token?: CancellationToken): Promise<readonly GitRepositoryContext[]>;
	readSessionComparison(directory: { readonly sessionId: string; readonly path: string; }, repositoryId: string, comparison: GitSessionComparison, signal: AbortSignal): Promise<GitSessionComparisonSnapshot>;
	/** Reads uncommitted changes within the selected checkout's existing directory grant. */
	readWorktreeChanges(sourcePath: string, query: 'summary' | 'diff', signal: AbortSignal): Promise<GitWorktreeChangesSnapshot>;
	/** Captures exact file contents and the local Git identity of a committed checkout root. */
	readWorktreeEditSnapshot(sourcePath: string, signal: AbortSignal): Promise<GitWorktreeEditSnapshot | undefined>;
	/** Checks the identity and changed paths of a checkout without reading file contents. */
	readWorktreeEditStatus(sourcePath: string, signal: AbortSignal): Promise<GitWorktreeEditStatus | undefined>;
	/** Clones into a new absolute host path. Ref selects a branch, tag or full commit ID. */
	clone(operationId: string, cloneUrl: string, targetPath: string, ref?: string): Promise<void>;
	/** Cancels only an operation issued by this connection, including before execution starts. */
	cancel(operationId: string): Promise<void>;
}
