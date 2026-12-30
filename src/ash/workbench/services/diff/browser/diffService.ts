import { IDiffProviderFactoryService } from '../../../../editor/browser/widget/diffEditor/diffProviderFactoryService.js';
import { type IDiffService } from '../common/diffService.js';

/** Creates frontend computations for editor comparisons and dirty-buffer Quick Diff. */
export class DiffService implements IDiffService {
	declare readonly _serviceBrand: undefined;
	constructor(@IDiffProviderFactoryService private readonly factory: IDiffProviderFactoryService) { }

	public createComputationService(options?: { readonly prewarm?: boolean; }): ReturnType<IDiffService['createComputationService']> {
		return this.factory.createDiffProvider(options);
	}
}
