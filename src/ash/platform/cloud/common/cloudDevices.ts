// Only these projections may cross the sessions IPC boundary.
export interface CloudDevice {
	readonly id: string;
	readonly account: string;
	readonly name: string;
}
export interface CloudPeer extends CloudDevice {
	readonly os: 'windows' | 'macos' | 'linux' | null;
	readonly busy: boolean;
}
export interface CloudDirectory {
	readonly me: CloudDevice;
	readonly peers: readonly CloudPeer[];
}
export interface CloudDeviceState {
	readonly origin: string;
	readonly directory?: CloudDirectory;
	readonly controller?: CloudDevice;
	readonly target?: CloudPeer;
	readonly ready: boolean;
}
export type CloudOutcome = { exit: number; } | { error: string; } | 'cancelled' | 'timedOut';
export interface CloudJob {
	readonly id: string;
	readonly kind: 'test' | 'exec';
	readonly startedAt: number;
	readonly outcome: CloudOutcome | null;
}
export interface CloudPage {
	readonly start: number;
	readonly next: number;
	readonly bytes: string;
	readonly outcome: CloudOutcome | null;
}
export interface CloudTestStart {
	readonly tree: string;
	readonly includedUntracked: number;
	readonly skippedUntracked: number;
	readonly syncMode?: 'full' | 'incremental' | 'unchanged';
	readonly uploadedBytes?: number;
	readonly cacheReused?: boolean;
	readonly id: string;
	readonly target: string;
	readonly name: string;
	readonly os: NonNullable<CloudPeer['os']>;
	readonly command: string[];
}

export type DeviceRequest =
	| { op: 'agentTest'; ticket: string; }
	| { op: 'agentLog'; target: string; id: string; cursor: number; }
	| { op: 'status' | 'revoke' | 'disconnect' | 'forget'; }
	| { op: 'pair'; origin: string; code: string; }
	| { op: 'allow' | 'select'; id: string; }
	| { op: 'run'; target: string; command: string[]; test: boolean; }
	| { op: 'jobs'; target: string; }
	| { op: 'read'; target: string; id: string; cursor: number; }
	| { op: 'cancel'; target: string; id: string; };

export type DeviceReply<T extends DeviceRequest> =
	T extends { op: 'agentTest'; } ? CloudTestStart :
	T extends { op: 'status'; } ? CloudDeviceState | undefined :
	T extends { op: 'run'; } ? { id: string; } | undefined :
	T extends { op: 'jobs'; } ? CloudJob[] :
	T extends { op: 'read' | 'agentLog'; } ? CloudPage : void;

export type DeviceClient = <T extends DeviceRequest>(request: T) => Promise<DeviceReply<T>>;
