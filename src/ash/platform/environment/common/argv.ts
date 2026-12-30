/** The folder or workspace requested by one desktop launch. */
export const enum WorkspaceOpenTargetKind {
	Automatic,
	Folder,
	Workspace,
	RemoteFolder,
	RemoteWorkspace,
}

export interface ILocalWorkspaceOpenTarget {
	readonly kind: WorkspaceOpenTargetKind.Automatic | WorkspaceOpenTargetKind.Folder | WorkspaceOpenTargetKind.Workspace;
	readonly path: string;
}

export interface IRemoteWorkspaceOpenTarget {
	readonly kind: WorkspaceOpenTargetKind.RemoteFolder | WorkspaceOpenTargetKind.RemoteWorkspace;
	readonly path: string;
	readonly sshHost: string;
}

export type IWorkspaceOpenTarget = ILocalWorkspaceOpenTarget | IRemoteWorkspaceOpenTarget;

/** Validated desktop requests, independent of Electron's process arguments. */
export interface IParsedLaunchArguments {
	readonly useInMemorySecretStorage?: boolean;
	readonly log?: readonly string[];
	readonly verbose?: boolean;
	readonly paths: readonly string[];
	readonly urls: readonly string[];
	readonly workspace?: IWorkspaceOpenTarget;
	readonly newWindow: boolean;
	readonly reuseWindow: boolean;
	readonly goto: boolean;
	readonly diff: boolean;
	readonly wait: boolean;
	readonly waitMarkerFilePath?: string;
}
