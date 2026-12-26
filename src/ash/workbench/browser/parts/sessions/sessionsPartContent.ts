import type { IDimension } from '../../../../base/browser/dom.js';
import type { Constructor } from '../../../../platform/instantiation/common/descriptors.js';
import { type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';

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

/** Windows register content kinds before constructing a part. Live parts own their instances. */
export const SessionsPartContentRegistry = new class {
	private readonly kinds = new Map<string, Constructor<ISessionsPartContent>>();

	register({ id, ctor }: { id: string; ctor: Constructor<ISessionsPartContent>; }): IDisposable {
		if (this.kinds.has(id)) throw new Error(`Sessions part content already registered: ${id}`);
		this.kinds.set(id, ctor);
		return toDisposable(() => this.kinds.delete(id));
	}

	get(id: string): Constructor<ISessionsPartContent> | undefined {
		return this.kinds.get(id);
	}
}();
