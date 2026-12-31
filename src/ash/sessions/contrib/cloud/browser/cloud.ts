import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export const cloudCommands = { sites: 'ashCloud.sites', files: 'ashCloud.files' };

export const ICloudService = createServiceIdentifier<ICloudService>('cloudService');

export interface ICloudService {
	readonly _serviceBrand: undefined;
	readonly origin: string | undefined;
	readonly temporary: boolean;
	readonly supportsPairing: boolean;
	discover(): Promise<string[]>;
	pair(origin: string, code: string): Promise<void>;
	select(origin: string | undefined): Promise<void>;
	authorize(origin: string, token: string): Promise<void>;
	getManagement(): Promise<ICloudManagement | undefined>;
}

export interface ICloudSite {
	readonly name: string;
	readonly url: string;
	readonly active: number | null;
	readonly versions: readonly { readonly version: number; readonly createdAt: number; }[];
}

export interface ICloudFile {
	readonly id: string;
	readonly name: string;
	readonly bytes: number;
	readonly url: string | null;
	readonly expiresAt: number | null;
}

/** A management operation stays bound to the server selected before the first prompt. */
export interface ICloudManagement {
	readonly origin: string;
	listSites(): Promise<ICloudSite[]>;
	publishSite(name: string, files: ReadonlyMap<string, File>, spa: boolean, active: number): Promise<string>;
	rollbackSite(name: string, version: number): Promise<void>;
	unpublishSite(name: string): Promise<void>;
	deleteSite(name: string): Promise<void>;
	listFiles(): Promise<ICloudFile[]>;
	uploadFile(file: File): Promise<void>;
	downloadFile(id: string): Promise<Blob>;
	createFileLink(id: string, seconds: number): Promise<string>;
	revokeFileLink(id: string): Promise<void>;
	deleteFile(id: string): Promise<void>;
}
