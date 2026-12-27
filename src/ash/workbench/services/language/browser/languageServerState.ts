import { localize } from '../../../../nls.js';
import type { LanguageServerState } from '../../../../platform/language/common/languageServerService.js';

export function languageServerStateLabel(state: LanguageServerState | undefined): string {
	switch (state?.type) {
		case undefined: return localize('languageServer.idle', 'Not started');
		case 'ready': return localize('languageServer.running', 'Running');
		case 'idle': return localize({ bundle: 'ash.settings', key: 'lsp.idle.state' }, 'Released while idle');
		case 'stopped': return localize('languageServer.stopped', 'Stopped');
		case 'starting': return localize('languageServer.starting', 'Starting…');
		case 'backingOff': return localize('languageServer.restarting', 'Restarting…');
		case 'failed':
		case 'crashLoop': return localize('languageServer.failed', 'Failed');
	}
}
