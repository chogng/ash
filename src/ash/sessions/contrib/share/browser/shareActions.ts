import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { URI } from '../../../../base/common/uri.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IShareService } from '../common/share.js';
import type { IShareSource, ShareTarget } from './share.js';
import { showShareDialog } from './shareDialog.js';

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
	const services = accessor.get(IInstantiationService);
	try {
		await accessor.get(IShareService).withShareProvider(source, provider => services.invokeFunction(showShareDialog, source, provider));
	} catch (error) {
		if (!isCancellationError(error)) await dialogs.error(toErrorMessage(error));
	}
}
