import type { IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize2 } from '../../../../nls.js';
import { shareDefaultDays } from '../../../../platform/share/common/shareProtocol.js';
import type { IShareableItem } from '../common/share.js';

export const shareCommand = {
	id: 'sessions.share', title: localize2('sessions.titlebar.share', 'Share'), icon: Lxicon.share,
	tooltip: localize2('sessions.share.detail', 'Share or export. New links expire after {0} days by default.', shareDefaultDays),
};

/** The caller owns previews and local export commands. */
export interface IShareSource extends IShareableItem {
	readonly description?: string;
	readonly previewText?: string;
	readonly accessDetail?: string;
	readonly icon?: Icon;
	readonly exportActions?: readonly IAction[];
	createPreview?(owner: Document, signal: AbortSignal): Promise<HTMLElement | undefined>;
}

/** A catalog item can defer opening its model until the Share command runs. */
export type ShareTarget = IShareSource | {
	readonly resource: URI;
	withSource(run: (source: IShareSource) => Promise<void>): Promise<void>;
};
