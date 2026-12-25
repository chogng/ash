import type { IDimension } from '../../../../base/browser/dom.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';

export interface ISessionsPartContentHost {
	readonly container: HTMLElement;
	readonly contentArea: HTMLElement;
}

/** Window-provided content whose lifetime is owned by the Sessions Part. */
export interface ISessionsPartContent extends IDisposable {
	layout(dimension: IDimension): void;
	setContentVisible(visible: boolean): void;
	focus(): void;
}
