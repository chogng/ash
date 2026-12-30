import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { runShare, shareCommand } from './shareActions.js';
import { IShareService, ShareService } from './shareService.js';

registerSingleton(IShareService, ShareService, InstantiationType.Delayed);
CommandsRegistry.register(shareCommand.id, runShare);
