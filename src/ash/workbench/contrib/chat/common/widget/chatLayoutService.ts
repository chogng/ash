import type { IObservable } from '../../../../../base/common/observable.js';
import { createServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';

export const CHAT_DEFAULT_MAX_CONTENT_WIDTH = 768;

export const IChatLayoutService = createServiceIdentifier<IChatLayoutService>('chatLayoutService');

/** Layout preferences shared by chat messages and the input. */
export interface IChatLayoutService {
	readonly _serviceBrand: undefined;
	readonly fontFamily: IObservable<string | null>;
	readonly fontSize: IObservable<number>;
	/** Maximum column width in pixels, or Infinity for the full available width. */
	readonly maxContentWidth: IObservable<number>;
}

/** A percentage keeps the full-width case usable in the column's inset calculation. */
export function toCssContentWidth(width: number): string {
	return Number.isFinite(width) ? `${width}px` : '100%';
}
