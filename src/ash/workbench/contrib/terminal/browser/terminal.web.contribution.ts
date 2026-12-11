import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ITerminalProfileResolverService } from '../common/terminal.js';
import { BrowserTerminalProfileResolverService } from './terminalProfileResolverService.js';
import { registerTerminalBackend } from './agentHostTerminalService.js';
import { RemoteTerminalBackend } from './remoteTerminalBackend.js';

// Both local server folders and SSH folders are hosted outside the Web renderer.
registerTerminalBackend('local', RemoteTerminalBackend);
registerTerminalBackend('remote', RemoteTerminalBackend);

registerSingleton(ITerminalProfileResolverService, BrowserTerminalProfileResolverService, InstantiationType.Delayed);
