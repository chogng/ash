import { isPackagePath } from '../../extensions/common/extensionValidator.js';
import type { DevelopmentEvent, DevelopmentLaunch, DevelopmentRequest } from './extensionHostDebug.js';

/** Development sessions belong to the launching desktop window. Only the child
 * desktop owns its temporary profile, package activation and permissions. */
export const DEVELOPMENT_LAUNCH = 'ash:extension-development:launch';
export const DEVELOPMENT_STOP = 'ash:extension-development:stop';
export const DEVELOPMENT_EVENT = 'ash:extension-development:event';
export const DEVELOPMENT_PROJECT = 'ash:extension-development:project';
export const DEVELOPMENT_REPORT = 'ash:extension-development:report';
export const DEVELOPMENT_RELOAD = 'ash:extension-development:reload';
export const DEVELOPMENT_REQUEST = 'ash:extension-development:request';

const sessionId = /^[a-zA-Z0-9-]{1,128}$/u;

export function validateDevelopmentLaunch(value: unknown): DevelopmentLaunch {
	const launch = value as Partial<DevelopmentLaunch> | null;
	if (!launch || typeof launch.id !== 'string' || !sessionId.test(launch.id)
		|| typeof launch.root !== 'string' || !/^(?:\/|[a-z]:[\\/])/iu.test(launch.root) || launch.root.includes('\0')
		|| typeof launch.path !== 'string' || !isPackagePath(launch.path)
		|| (launch.target !== 'agents' && launch.target !== 'ide' && launch.target !== 'both')) {
		throw new TypeError('Invalid extension development launch');
	}
	return { id: launch.id, root: launch.root, path: launch.path, target: launch.target };
}

export function validateDevelopmentEvent(value: unknown): DevelopmentEvent {
	const event = value as Partial<DevelopmentEvent> | null;
	if (!event || typeof event.id !== 'string' || !sessionId.test(event.id) || typeof event.message !== 'string' || event.message.length > 4096
		|| !event.kind || !['output', 'error', 'exit', 'stopped', 'continued', 'attached', 'detached'].includes(event.kind)) {
		throw new TypeError('Invalid extension development event');
	}
	return { id: event.id, kind: event.kind, message: event.message };
}

export function validateDevelopmentRequest(value: unknown): DevelopmentRequest {
	const request = value as Record<string, unknown> | null;
	if (!request || typeof request.id !== 'string' || !sessionId.test(request.id)) throw new TypeError('Invalid development session');
	const { id, command, path, lines, reference } = request;
	switch (command) {
		case 'setBreakpoints':
			if (typeof path === 'string' && path !== '.' && isPackagePath(path) && Array.isArray(lines) && lines.length <= 512
				&& lines.every(line => Number.isSafeInteger(line) && line > 0 && line <= 10_000_000)) return { id, command, path, lines };
			break;
		case 'variables': case 'scopes':
			if (typeof reference === 'number' && Number.isSafeInteger(reference) && reference > 0) return { id, command, reference };
			break;
		case 'pause': case 'continue': case 'next': case 'stepIn': case 'stepOut': case 'stackTrace':
			return { id, command };
	}
	throw new TypeError('Invalid development debug request');
}
