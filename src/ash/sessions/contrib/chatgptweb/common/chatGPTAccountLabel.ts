import { localize } from '../../../../nls.js';
import { registerAccountProviderPresentation } from '../../../../platform/accounts/common/accountService.js';

registerAccountProviderPresentation('chatgpt-web', {
	label: () => localize({ bundle: 'ash', key: 'workbench.chatgptWebAccount' }, 'ChatGPT Web'),
	loginMethod: { type: 'provider', provider: 'chatgpt-web', method: 'device-code' },
});
