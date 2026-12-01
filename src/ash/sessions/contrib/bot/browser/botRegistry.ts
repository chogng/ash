import type { IDimension } from '../../../../base/browser/dom.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IObservable, IReader } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';

export const botsResource = URI.from({ scheme: 'ash-bots', path: '/page' });

export interface IBotThread extends IActiveSessionThread {
	readonly label: string;
	readonly detail: string;
}

export interface IBotNavigation extends IDisposable {
	readonly threads: IObservable<readonly IBotThread[]>;
	readonly selection: IObservable<IBotThread | undefined>;
	readonly preview: IObservable<IActiveSessionThread | undefined>;
	select(thread: IActiveSessionThread): void;
}

export interface IBotEditorOptions {
	readonly parent: HTMLElement;
	readonly busy: IObservable<boolean>;
	readonly navigation: IBotNavigation;
	runAction<T>(
		action: (isCurrent: () => boolean, token: CancellationToken) => Promise<T>,
		submission?: { readonly signal?: AbortSignal; },
	): Promise<T | undefined>;
}

export interface IBotEditorContent extends IDisposable {
	setActive(active: boolean): void;
	setVisible(visible: boolean): void;
	layout(dimension: IDimension): void;
	clearInput(): void;
	focus(): void;
	getAccessibleContent(focused: Element | null): string;
	getActiveConversation(reader?: IReader): IActiveSessionThread | undefined;
}

interface IBotDescriptor {
	readonly id: string;
	readonly title: string;
	readonly icon: Icon;
	readonly help: string;
	readonly navigation: new (...services: any[]) => IBotNavigation;
	readonly editor: new (options: IBotEditorOptions, ...services: any[]) => IBotEditorContent;
}

const bots = new Map<string, IBotDescriptor>();

/** Built-in features register before Sessions creates its Bots view state. */
export const BotRegistry = {
	register(descriptor: IBotDescriptor): void {
		if (bots.has(descriptor.id)) {
			throw new Error(`Bot '${descriptor.id}' is already registered`);
		}
		bots.set(descriptor.id, descriptor);
	},
	getBots(): Iterable<IBotDescriptor> {
		return bots.values();
	},
};
