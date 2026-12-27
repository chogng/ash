/** The public URL is read-only. Only the management endpoint accepts the owner's credential. */
export const shareMaxBytes = 4 * 1024 * 1024;
export const shareMaxPages = 64;
export const shareDefaultDays = 7;
export const shareCreationWindow = 15 * 60_000;
export const shareVersion = /^[a-f0-9]{64}$/u;
export const sharePagePath = /^(?:[a-z0-9][a-z0-9-]{0,63}\/)?index\.html$/u;

export interface IShareFile {
	readonly path: string;
	readonly contentType: 'text/html';
	readonly content: string;
}

export interface IShareLink {
	readonly id: string;
	readonly url: string;
	readonly title: string;
	readonly version: string;
	readonly expiresAt?: number;
}

export interface IShareProvider {
	getShareLink(): Promise<IShareLink | undefined>;
	provideShare(seconds: number): Promise<IShareLink | undefined>;
	update?(link: IShareLink): Promise<IShareLink | undefined>;
	setExpiration(link: IShareLink, seconds: number): Promise<IShareLink>;
	stopSharing(link: IShareLink): Promise<void>;
}
