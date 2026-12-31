import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IShareableItem, IShareProvider } from '../../../../workbench/contrib/share/common/share.js';
import { IShareLinkService } from './share.js';
import { showShareDialog } from './shareDialog.js';

export class ShareProvider implements IShareProvider {
	readonly id = 'sessions.share';
	readonly label = localize('sessions.share.provider', 'Share snapshot or export');
	readonly priority = 0;
	readonly selector = '*';

	constructor(
		@IShareLinkService private readonly links: IShareLinkService,
		@IInstantiationService private readonly services: IInstantiationService,
	) { }

	async prepareShare(item: IShareableItem): Promise<boolean> {
		return this.links.getShareSession(item)?.isCurrent() ?? false;
	}

	async provideShare(item: IShareableItem, token: CancellationToken): Promise<undefined> {
		const session = this.links.getShareSession(item);
		if (token.isCancellationRequested || !session?.isCurrent()) return;
		// The dialog copies only on explicit request and stays open for link management.
		await this.services.invokeFunction(showShareDialog, session, token);
	}
}
