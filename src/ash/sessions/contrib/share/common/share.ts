import type { IObservable } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IShareFile } from '../../../../platform/share/common/shareProtocol.js';

export const IShareService = createServiceIdentifier<IShareService>('shareService');

export interface IShareableItem {
	readonly immutable?: boolean;
	readonly privateOrigin?: string;
	readonly resource: URI;
	readonly title: string;
	isCurrent?(): boolean;
	canRender?(): boolean;
	render(): ShareContent | Promise<ShareContent>;
}

export interface ISharePayload {
	readonly contentType: string;
	readonly content: string;
}

type ShareContent = readonly IShareFile[] | ISharePayload;

export interface ISavedShare {
	readonly resource: URI;
	readonly title: string;
	readonly id: string;
	readonly privateOrigin?: string;
}

export interface IShareService {
	readonly _serviceBrand: undefined;
	readonly sharingResources: IObservable<ReadonlySet<string>>;
	withShareProvider(item: IShareableItem, run: (provider: IShareProvider) => Promise<void>): Promise<void>;
	getShareLink(resource: URI, privateOrigin?: string, refresh?: boolean): Promise<IShareLink | undefined>;
	stopSharing(resource: URI, current: IShareLink, privateOrigin?: string): Promise<void>;
	listShares(scheme: string): Promise<ISavedShare[]>;
	revoke(saved: ISavedShare): Promise<void>;
}

/** The URL is read-only. Only the management endpoint accepts the owner's credential. */
export interface IShareLink {
	readonly id: string;
	readonly url: string;
	readonly title: string;
	readonly version: string;
	readonly expiresAt?: number;
}

export interface IShareProvider {
	readonly configured: boolean;
	isCurrent(): boolean;
	getShareLink(): Promise<IShareLink | undefined>;
	provideShare(seconds: number): Promise<IShareLink | undefined>;
	update?(link: IShareLink): Promise<IShareLink | undefined>;
	setExpiration(link: IShareLink, seconds: number): Promise<IShareLink>;
	stopSharing(link: IShareLink): Promise<void>;
}
