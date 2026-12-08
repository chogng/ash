import { Disposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../common/contributions.js';
import { IMultiDiffSourceResolverService } from '../../multiDiffEditor/browser/multiDiffSourceResolverService.js';
import { ChangesMultiDiffSourceResolver } from './changesMultiDiffSourceResolver.js';

class ChangesMultiDiffSourceContribution extends Disposable {
	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IMultiDiffSourceResolverService resolvers: IMultiDiffSourceResolverService,
	) {
		super();
		this._register(resolvers.registerResolver(instantiationService.createInstance(ChangesMultiDiffSourceResolver)));
	}
}

// The resolver needs IEditorService, which the Workbench registers after BlockStartup.
registerWorkbenchContribution('sessions.contrib.multiDiffSource', WorkbenchPhase.BlockRestore,
	accessor => accessor.get(IInstantiationService).createInstance(ChangesMultiDiffSourceContribution));
