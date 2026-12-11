import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { registerAction2 } from '../../../../platform/actions/common/actions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../common/contributions.js';
import { NewFileFromTemplateAction } from './commands/fileTemplateSnippets.js';
import { SnippetCompletionProvider } from './snippetCompletionProvider.js';
import { ISnippetsService } from './snippets.js';
import { SnippetsService } from './snippetsService.js';
import { TabCompletionController } from './tabCompletion.js';

// Declarative extension startup resolves this service to install its snippet handler synchronously.
registerSingleton(ISnippetsService, SnippetsService, InstantiationType.Eager);
registerAction2(NewFileFromTemplateAction);

registerWorkbenchContribution('workbench.contrib.snippets', WorkbenchPhase.BlockStartup, accessor => {
	const services = accessor.get(IInstantiationService);
	const contribution = new DisposableStore();
	try {
		contribution.add(services.createInstance(SnippetCompletionProvider));
		contribution.add(services.createInstance(TabCompletionController));
		return contribution;
	} catch (error) {
		contribution.dispose();
		throw error;
	}
});
