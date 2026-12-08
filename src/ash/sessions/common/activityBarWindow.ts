import { isRecord } from '../../base/common/types.js';

export const sessionsActivityBarWidth = 52;
export const ActivityBarWindowNamePrefix = 'ash-sessions-activity-bar-';
export const SESSIONS_ACTIVITY_BAR_WINDOW_READY = 'ash:sessions:activity-bar-window-ready';
export const SESSIONS_ACTIVITY_BAR_WINDOW_VISIBILITY = 'ash:sessions:activity-bar-window-visibility';

export function isActivityBarWindowName(name: string): boolean {
	return name.startsWith(ActivityBarWindowNamePrefix)
		&& /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(name.slice(ActivityBarWindowNamePrefix.length));
}

export function validateActivityBarWindowName(value: unknown): string {
	if (typeof value !== 'string' || !isActivityBarWindowName(value)) throw new TypeError('Invalid Sessions Activity Bar window');
	return value;
}

export function validateActivityBarWindowVisibility(value: unknown): { name: string; visible: boolean; } {
	if (!isRecord(value) || typeof value.visible !== 'boolean') throw new TypeError('Invalid Sessions Activity Bar visibility');
	return { name: validateActivityBarWindowName(value.name), visible: value.visible };
}
