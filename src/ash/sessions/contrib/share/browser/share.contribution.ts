import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IShareService } from '../common/share.js';
import { shareCommand } from './share.js';
import { runShare } from './shareActions.js';
import { ShareService } from './shareService.js';

registerSingleton(IShareService, ShareService, InstantiationType.Delayed);
CommandsRegistry.register(shareCommand.id, runShare);
