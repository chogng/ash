import { getBrowserFeatures } from '../../base/browser/browser.js';
import { isWeb } from '../../base/common/platform.js';

/** Decide once per web embedder. Desktop windows keep their layout at any width. */
export function isPhoneViewport(width: number, navigator: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>): boolean {
	const { isIOS, isAndroid } = getBrowserFeatures(navigator);
	// Some WebKit hosts report zero touch points with an explicit iPhone UA.
	// Keep the touch check for iPads using the desktop Macintosh identity.
	return width > 0 && width < 640 && (isIOS || isAndroid || navigator.userAgent.includes('iPhone'));
}

export const sessionsPartIds = ['titlebar', 'sidebar', 'sessions', 'editor', 'auxiliarybar'] as const;
export type SessionsPartId = (typeof sessionsPartIds)[number] | 'customview';
export const defaultSidebarWidth = 280;
export const minimumSidebarWidth = isWeb ? 270 : 170;

export interface IPartSizeDefaults {
	readonly sideBarSize: number;
	readonly auxiliaryBarSize: number;
	readonly sessionsWidth: number;
}

export interface IPartVisibilityDefaults {
	readonly sidebar: boolean;
	readonly auxiliaryBar: boolean;
	readonly sessions: boolean;
	readonly editor: boolean;
}

/** Appearance geometry shared by every Sessions page; page identity never changes these metrics. */
export class SessionsLayoutPolicy {
	public getPartVisibilityDefaults(): IPartVisibilityDefaults {
		return { sidebar: true, auxiliaryBar: true, sessions: true, editor: false };
	}

	public getPartSizes(width: number, _height: number): IPartSizeDefaults {
		return { sideBarSize: defaultSidebarWidth, auxiliaryBarSize: 340, sessionsWidth: width - defaultSidebarWidth };
	}
}
