import './snippets.service.contribution.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../common/contributions.js';
import { NewFileFromTemplateAction } from './commands/fileTemplateSnippets.js';
import { SnippetCompletionProvider } from './snippetCompletionProvider.js';
import { TabCompletionController } from './tabCompletion.js';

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
