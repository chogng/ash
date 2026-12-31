import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IShareService } from '../../../../workbench/contrib/share/common/share.js';
import { IShareLinkService, shareCommand } from './share.js';
import { runShare } from './shareActions.js';
import { ShareLinkService } from './shareLinkService.js';
import { ShareProvider } from './shareProvider.js';

registerSingleton(IShareLinkService, ShareLinkService, InstantiationType.Delayed);
registerWorkbenchContribution('sessions.contrib.share', WorkbenchPhase.BlockRestore, accessor =>
	accessor.get(IShareService).registerShareProvider(accessor.get(IInstantiationService).createInstance(ShareProvider)));
CommandsRegistry.register(shareCommand.id, runShare);
