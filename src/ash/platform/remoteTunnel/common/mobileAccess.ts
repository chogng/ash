import { URI } from '../../../base/common/uri.js';
import { buildOpenSessionLinkUri, parseOpenSessionLinkUri, type OpenSessionLink } from '../../agentHost/common/openSessionLink.js';
import { isSshRelayAlias } from './remoteTunnel.js';

export interface MobileRelay {
	readonly alias: string;
	readonly port: number;
}

/** The relay's reverse proxy targets this loopback port. The desktop chooses its own port. */
export function parseMobileRelay(value: unknown): MobileRelay | undefined {
	if (typeof value !== 'string' || value.length > 259) return undefined;
	const [alias, text = '5175', ...rest] = value.split(':');
	const port = Number(text);
	if (rest.length || !isSshRelayAlias(alias) || !/^[1-9][0-9]{3,4}$/.test(text) || port < 1024 || port > 65535) return undefined;
	return { alias: alias.toLowerCase(), port };
}

// A dedicated entry lets Sessions keep hosted device state in the paired tab.
export const hostedMobileEntry = '/ash/mobile/';
export const hostedMobileKey = 'ash-mobile-v2';
export const mobileAccessChannel = 'mobileAccess';

export type MobileAccessStatus =
	| { readonly state: 'inactive'; readonly configured: boolean; readonly cloud?: boolean; }
	| { readonly state: 'starting' | 'otherWindow' | 'reconnecting'; }
	| { readonly state: 'pairing'; readonly link: string; }
	| { readonly state: 'paired'; readonly encrypted?: true; };

export const mobileAccessCommand = 'workbench.action.connectPhone';

/** The ticket authorizes the profile. The conversation only selects a destination. */
export function mobileInvitation(link: string, mode: 'chat' | 'code', target?: OpenSessionLink): string {
	const url = new URL(link);
	const params = new URLSearchParams(url.hash.slice(1));
	params.set('ash-mode', mode);
	if (target?.connectionAuthority === 'local') {
		params.set('ash-conversation', buildOpenSessionLinkUri(target.sessionId, target.threadId, 'local').toString());
	}
	url.hash = params.toString();
	return url.href;
}

export function mobileDestination(location: Readonly<Pick<URL, 'hash' | 'origin'>>) {
	const params = new URLSearchParams(location.hash.slice(1));
	const mode = params.get('ash-mode');
	if (!(params.get('ash-ticket') || params.get(hostedMobileKey)) || params.get('ash-endpoint') !== location.origin || mode !== 'chat' && mode !== 'code') return undefined;
	const value = params.get('ash-conversation');
	if (value === null) return { mode } as const;
	try {
		const { connectionAuthority, sessionId, threadId } = parseOpenSessionLinkUri(URI.parse(value, true));
		if (connectionAuthority !== 'local' || sessionId.startsWith('ash-session:') || threadId.startsWith('ash-session:')) return undefined;
		return { mode, conversation: { sessionId, threadId } } as const;
	} catch {
		return undefined;
	}
}
