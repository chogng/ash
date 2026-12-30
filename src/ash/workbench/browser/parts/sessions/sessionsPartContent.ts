import type { IDimension } from '../../../../base/browser/dom.js';
import { type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { BrandedService, IConstructorSignature } from '../../../../platform/instantiation/common/instantiation.js';

export interface ISessionsPartContentHost {
	requestLayout(): void;
}

/** Window-provided content whose lifetime is owned by the Sessions Part. */
export interface ISessionsPartContent extends IDisposable {
	render(contentArea: HTMLElement): void;
	layout(dimension: IDimension): void;
	setVisible(visible: boolean): void;
	focus(): void;
}

export interface ISessionsPartContentDescriptor {
	readonly id: string;
	readonly ctor: IConstructorSignature<ISessionsPartContent, [ISessionsPartContentHost]>;
}

interface ISessionsPartContentRegistration<Services extends BrandedService[]> {
	readonly id: string;
	readonly ctor: new (host: ISessionsPartContentHost, ...services: Services) => ISessionsPartContent;
}

export interface ISessionsPartContentRegistry {
	register<Services extends BrandedService[]>(descriptor: ISessionsPartContentRegistration<Services>): IDisposable;
	get(id: string): ISessionsPartContentDescriptor | undefined;
}

/** Windows register content kinds before constructing a part. Live parts own their instances. */
export const SessionsPartContentRegistry: ISessionsPartContentRegistry = new class implements ISessionsPartContentRegistry {
	private readonly descriptors = new Map<string, ISessionsPartContentDescriptor>();

	register<Services extends BrandedService[]>(descriptor: ISessionsPartContentRegistration<Services>): IDisposable {
		const { id, ctor } = descriptor;
		if (this.descriptors.has(id)) throw new Error(`Sessions part content already registered: ${id}`);
		const registered: ISessionsPartContentDescriptor = { id, ctor: ctor as ISessionsPartContentDescriptor['ctor'] };
		this.descriptors.set(id, registered);
		return toDisposable(() => {
			if (this.descriptors.get(id) === registered) this.descriptors.delete(id);
		});
	}

	get(id: string): ISessionsPartContentDescriptor | undefined {
		return this.descriptors.get(id);
	}
}();
