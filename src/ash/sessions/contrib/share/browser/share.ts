import type { IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize2 } from '../../../../nls.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { shareDefaultDays, type IShareFile } from '../../../../platform/share/common/shareProtocol.js';
import type { IShareableItem } from '../../../../workbench/contrib/share/common/share.js';

export const shareCommand = {
	id: 'sessions.share', title: localize2('sessions.titlebar.share', 'Share'), icon: Lxicon.share,
	tooltip: localize2('sessions.share.detail', 'Share or export. New links expire after {0} days by default.', shareDefaultDays),
};

/** The caller owns previews and local export commands. */
export interface IShareSource {
	readonly immutable?: boolean;
	readonly privateOrigin?: string;
	readonly resource: URI;
	readonly title: string;
	readonly description?: string;
	readonly previewText?: string;
	readonly accessDetail?: string;
	readonly icon?: Icon;
	readonly exportActions?: readonly IAction[];
	isCurrent?(): boolean;
	canRender?(): boolean;
	render(): ShareContent | Promise<ShareContent>;
	createPreview?(owner: Document, signal: AbortSignal): Promise<HTMLElement | undefined>;
}

/** A catalog item can defer opening its model until the Share command runs. */
export type ShareTarget = IShareSource | {
	readonly resource: URI;
	withSource(run: (source: IShareSource) => Promise<void>): Promise<void>;
};

export const IShareLinkService = createServiceIdentifier<IShareLinkService>('shareLinkService');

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

export interface IShareLinkService {
	readonly _serviceBrand: undefined;
	readonly sharingResources: IObservable<ReadonlySet<string>>;
	withShareSource(source: IShareSource, run: (item: IShareableItem) => Promise<void>): Promise<void>;
	getShareSession(item: IShareableItem): IShareSession | undefined;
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

export interface IShareSession {
	readonly source: IShareSource;
	readonly configured: boolean;
	isCurrent(): boolean;
	getShareLink(): Promise<IShareLink | undefined>;
	createLink(seconds: number): Promise<IShareLink | undefined>;
	update?(link: IShareLink): Promise<IShareLink | undefined>;
	setExpiration(link: IShareLink, seconds: number): Promise<IShareLink>;
	stopSharing(link: IShareLink): Promise<void>;
}
