import type { HostCredentialResponse } from '../../../../../../.build/protocol/typescript/chatgpt-web/HostCredentials.js';

function isFrame(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isHeaderMap(value: unknown): boolean {
	return isFrame(value) && Object.values(value).every(header => typeof header === 'string');
}

/** Validates private responses before they reach the connection or a request in flight. */
export function decodeHostCredentialResponse(value: unknown): HostCredentialResponse {
	if (isFrame(value)) {
		const validKeys = (...keys: string[]) => Object.keys(value).every(key => key === 'kind' || keys.includes(key));
		switch (value.kind) {
			case 'ready':
			case 'changed': {
				const ready = value.kind === 'ready';
				if (typeof value.context === 'string'
					&& (!('cacheScope' in value) || typeof value.cacheScope === 'string')
					&& (ready ? value.version === 1 && validKeys('version', 'context', 'cacheScope') : validKeys('context', 'cacheScope'))) {
					return value as HostCredentialResponse;
				}
				break;
			}
			case 'authorized':
			case 'recovered':
				if (validKeys('headers') && (isHeaderMap(value.headers) || (value.kind === 'recovered' && value.headers === null))) {
					return value as HostCredentialResponse;
				}
				break;
			case 'released':
				if (validKeys()) {
					return { kind: 'released' };
				}
				break;
			case 'failure':
				if (validKeys('reason') && (value.reason === 'unavailable' || value.reason === 'accountChanged' || value.reason === 'invalidRequest')) {
					return { kind: 'failure', reason: value.reason };
				}
				break;
		}
	}
	throw new TypeError('Invalid native ChatGPT credential frame');
}
