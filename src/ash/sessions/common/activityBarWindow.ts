import { isRecord } from '../../base/common/types.js';

export const sessionsActivityBarWidth = 52;
export const ActivityBarWindowNamePrefix = 'ash-sessions-activity-bar-';
export const SESSIONS_ACTIVITY_BAR_WINDOW_LAYOUT = 'ash:sessions:activity-bar-window-layout';
export const SESSIONS_ACTIVITY_BAR_WINDOW_PLACEMENT = 'ash:sessions:activity-bar-window-placement';

export interface IActivityBarWindowLayout {
	readonly name: string;
	/** Intrinsic height in renderer CSS pixels. Null keeps the rail hidden until it can be measured. */
	readonly contentHeight: number | null;
}

export interface IActivityBarWindowInsets {
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly left: number;
}

export interface IActivityBarWindowPlacement {
	readonly name: string;
	/** Insets in renderer CSS pixels. Null switches the activity bar back to its in-window host. */
	readonly contentInsets: IActivityBarWindowInsets | null;
}

export function isActivityBarWindowName(name: string): boolean {
	return name.startsWith(ActivityBarWindowNamePrefix)
		&& /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(name.slice(ActivityBarWindowNamePrefix.length));
}

function validateActivityBarWindowName(value: unknown): string {
	if (typeof value !== 'string' || !isActivityBarWindowName(value)) throw new TypeError('Invalid Sessions Activity Bar window');
	return value;
}

export function validateActivityBarWindowLayout(value: unknown): IActivityBarWindowLayout {
	if (!isRecord(value)) throw new TypeError('Invalid Sessions Activity Bar layout');
	const name = validateActivityBarWindowName(value.name);
	const { contentHeight } = value;
	if (contentHeight !== null && (typeof contentHeight !== 'number' || !Number.isFinite(contentHeight) || contentHeight <= 0)) {
		throw new TypeError('Invalid Sessions Activity Bar height');
	}
	return { name, contentHeight };
}

export function validateActivityBarWindowPlacement(value: unknown): IActivityBarWindowPlacement {
	if (!isRecord(value)) throw new TypeError('Invalid Sessions Activity Bar placement');
	const name = validateActivityBarWindowName(value.name);
	if (value.contentInsets === null) return { name, contentInsets: null };
	if (!isRecord(value.contentInsets)) throw new TypeError('Invalid Sessions Activity Bar insets');
	const { top, right, bottom, left } = value.contentInsets;
	if (!isValidInset(top) || !isValidInset(right) || !isValidInset(bottom) || !isValidInset(left)) {
		throw new TypeError('Invalid Sessions Activity Bar insets');
	}
	return { name, contentInsets: { top, right, bottom, left } };
}

function isValidInset(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
