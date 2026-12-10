import { registerWorkbenchServiceContribution, WorkbenchServiceContributionPhase } from '../../../browser/workbenchServiceContributions.js';
import { IExtensionService } from '../../../services/extensions/common/extensionService.js';
import { ISnippetsService } from './snippets.js';
import { SnippetsService } from './snippetsService.js';

// The declaration transaction needs its snippet owner before view/completion startup.
registerWorkbenchServiceContribution({
	service: ISnippetsService,
	dependencies: [IExtensionService],
	install: context => context.register(context.container.createInstance(SnippetsService)),
}, WorkbenchServiceContributionPhase.BeforeExtensionActivation);
