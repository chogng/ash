import { Disposable } from '../../../../base/common/lifecycle.js';
import { ICodebaseSymbolsService } from '../../../../platform/codebaseSymbols/common/codebaseSymbolsService.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { AppServerCodebaseSymbolsService } from './appServerCodebaseSymbolsService.js';
import { registerCodebaseSymbolsWorkspaceSymbolProvider } from './codebaseSymbolsWorkspaceSymbolProvider.js';

class CodebaseSymbolsContribution extends Disposable {
	constructor(
		@ILanguageFeaturesService languageFeatures: ILanguageFeaturesService,
		@ICodebaseSymbolsService symbols: ICodebaseSymbolsService,
		@IWorkspaceContextService workspace: IWorkspaceContextService,
	) {
		super();
		this._register(registerCodebaseSymbolsWorkspaceSymbolProvider(languageFeatures, symbols, workspace));
	}
}

registerSingleton(ICodebaseSymbolsService, AppServerCodebaseSymbolsService, InstantiationType.Delayed);
registerWorkbenchContribution2('workbench.contrib.codebaseSymbols', CodebaseSymbolsContribution, WorkbenchPhase.BlockRestore);
