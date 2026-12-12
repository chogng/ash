import { localize } from '../../../../nls.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { createDevelopmentProject } from '../../../services/extensions/electron-browser/extensionDevelopmentProject.js';

CommandsRegistry.register('ash.extensions.requestDevelopmentEndpoint', async accessor => {
	const result = await accessor.get(IDialogService).input({
		title: localize('extensionDevelopment.endpoint', 'MCP server'),
		message: localize('extensionDevelopment.endpointInput', 'Enter the public HTTPS endpoint. Do not include credentials or query parameters.'),
		inputs: [{ placeholder: 'https://example.com/mcp' }],
		primaryButton: localize('extensionDevelopment.continue', 'Continue'),
	});
	if (!result.confirmed) return;
	const value = result.values?.[0]?.trim() ?? '';
	const url = URL.canParse(value) ? new URL(value) : undefined;
	if (!url || url.protocol !== 'https:' || url.username || url.password || value.includes('?') || value.includes('#')
		|| url.hostname.length > 253 || url.hostname.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(part))) {
		throw new Error(localize('extensionDevelopment.invalidEndpoint', 'A public HTTPS endpoint without credentials, a query or a fragment is required.'));
	}
	return url.href;
});

CommandsRegistry.register('ash.extensions.createDevelopmentProject', (accessor, folderUri, templates, toolchain) =>
	createDevelopmentProject(accessor, folderUri, templates, toolchain));
