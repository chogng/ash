import type { IObservable } from '../../../base/common/observable.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

export const IProfileStorageService = createDecorator<IProfileStorageService>('profileStorageService');
export const desktopStorageChannelName = 'desktopStorage';

/** Desktop projects use a direct child of the configured working directory. */
export interface IProjectFolderService {
	readonly _serviceBrand: undefined;
	preview(name: string, start: number): Promise<string>;
	ensure(id: string, name: string, start: number): Promise<string>;
}

export const IProjectFolderService = createDecorator<IProjectFolderService>('projectFolderService');

export interface DesktopSessionFolder {
	readonly path: string;
	/** True only for the call that created the directory itself. */
	readonly created: boolean;
}

export interface DesktopStorageRoots {
	readonly desktopRoot: string;
	readonly workbenchStatePath: string;
	readonly artifactRoot?: string;
}

export interface ProfileStorageUsage {
	readonly profileRoot: string;
	readonly worktreeRoot: string;
	readonly desktop: { readonly root: string; readonly bytes: number; } | undefined;
	readonly worktreeBytes: number;
	readonly sessionBytes: number;
	readonly projectFilesBytes: number;
	readonly artifactBytes?: number;
	readonly otherBytes: number;
	readonly complete: boolean;
}

export interface ProfileStorageOverview extends ProfileStorageUsage {
	readonly worktreeAvailableBytes?: number;
	readonly worktrees: readonly ProfileStorageWorktree[];
}

export interface WorktreeCleanupTarget {
	readonly sessionId: string;
	readonly threadId: string;
	readonly revision: number;
	readonly path: string;
}

export interface ProfileStorageWorktree extends WorktreeCleanupTarget {
	readonly title: string;
	readonly sizeBytes: number | null;
}

export interface WorktreePreferences {
	readonly root: string | null;
	readonly fetchBeforeCreate: boolean;
	readonly autoCleanupEnabled: boolean;
	readonly keepCount: number;
	readonly confirmDelete: boolean;
}

export interface RetainedDirectory {
	readonly title: string | null;
	readonly path: string;
	readonly reason: 'changes' | 'shared' | 'pending' | 'unavailable';
	readonly sizeBytes: number | null;
	readonly changes: readonly string[];
	readonly truncated: boolean;
	readonly git: boolean;
	readonly discardRevision: string | null;
}

export interface ManagedWorktree {
	readonly path: string;
	readonly title: string;
	readonly active: boolean;
	readonly cleanup: WorktreeCleanupTarget | undefined;
}

export interface ManagedWorktrees {
	readonly revision: number;
	readonly defaultRoot: string;
	readonly preferences: WorktreePreferences;
	readonly items: readonly ManagedWorktree[];
}

export interface IProfileStorageService {
	readonly _serviceBrand: undefined;
	/** Last displayable totals, including a saved estimate before the first live measurement. */
	readonly overview: IObservable<ProfileStorageUsage | undefined>;
	readOverview(signal: AbortSignal): Promise<ProfileStorageOverview>;
	refreshOverview(): Promise<ProfileStorageOverview>;
	/** Clears Chromium HTTP and generated code caches without clearing site storage or Ash profile data. */
	clearDesktopCache(): Promise<void>;
	readWorktrees(signal: AbortSignal): Promise<ManagedWorktrees>;
	/** Pass local session IDs for a deletion preview, or an empty list for the retained inventory. */
	readRetainedDirectories(sessionIds: readonly string[], signal?: AbortSignal): Promise<readonly RetainedDirectory[]>;
	openWorktreeDirectory(path: string): Promise<void>;
	discardRetainedDirectory(directory: RetainedDirectory): Promise<void>;
	configureWorktrees(preferences: WorktreePreferences, expectedRevision: number): Promise<void>;
	cleanWorktree(worktree: WorktreeCleanupTarget): Promise<void>;
}
