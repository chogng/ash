import { CancellationToken } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { URI } from '../../../../base/common/uri.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IShareService } from '../../../../workbench/contrib/share/common/share.js';
import { IShareLinkService, type IShareSource, type ShareTarget } from './share.js';

export function runShare(accessor: ServicesAccessor, target?: unknown) {
	if (!target || typeof target !== 'object') return;
	const source = ('shareSource' in target ? target.shareSource : target) as ShareTarget | undefined;
	if (!source || !URI.isUri(source.resource)) return;
	if ('withSource' in source) {
		if (typeof source.withSource !== 'function') return;
		const services = accessor.get(IInstantiationService);
		return source.withSource(value => services.invokeFunction(share, value));
	}
	if (typeof source.render !== 'function') return;
	return share(accessor, source);
}

export async function share(accessor: ServicesAccessor, source: IShareSource): Promise<void> {
	const dialogs = accessor.get(IDialogService);
	const shares = accessor.get(IShareService);
	const links = accessor.get(IShareLinkService);
	const clipboard = accessor.get(IClipboardService);
	try {
		await links.withShareSource(source, async item => {
			const result = await shares.provideShare(item, CancellationToken.None);
			if (result && links.getShareSession(item)?.isCurrent()) await clipboard.writeText(result.toString());
		});
	} catch (error) {
		if (!isCancellationError(error)) await dialogs.error(toErrorMessage(error));
	}
}
