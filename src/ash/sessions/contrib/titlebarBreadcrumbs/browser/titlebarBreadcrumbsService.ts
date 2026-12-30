import type { IAction } from '../../../../base/common/actions.js';
import { toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { derived, observableFromEvent, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export interface BreadcrumbLink {
	readonly label: string;
	readonly run: () => void;
}

export interface BreadcrumbPath {
	readonly id: string;
	readonly parents?: readonly BreadcrumbLink[];
	readonly current: string;
	readonly tooltip?: string;
	readonly busy?: boolean;
	readonly rename?: {
		readonly label: string;
		readonly validate: (value: string) => string | undefined;
		readonly run: (value: string, signal: AbortSignal) => Promise<void>;
	};
	readonly getActions?: (rename: () => void, restoreFocus: () => boolean) => readonly IAction[];
}

export interface TitlebarBreadcrumbsProvider {
	readonly when: ContextKeyExpression;
	readonly root: BreadcrumbLink;
	readonly path: IObservable<BreadcrumbPath | undefined>;
	readonly navigationLabel?: string;
	readonly heading?: boolean;
	readonly menuLabel?: string;
	readonly picker?: {
		readonly label: string;
		readonly searchLabel: string;
		readonly filterStatus: (count: number) => string;
		readonly getActions: () => readonly IAction[];
	};
}

export const ITitlebarBreadcrumbsService = createServiceIdentifier<ITitlebarBreadcrumbsService>('titlebarBreadcrumbsService');

export interface ITitlebarBreadcrumbsService {
	readonly _serviceBrand: undefined;
	readonly activeProvider: IObservable<TitlebarBreadcrumbsProvider | undefined>;
	registerProvider(provider: TitlebarBreadcrumbsProvider): IDisposable;
}

/** Select one source for the window, even when a custom view covers a retained editor. */
export class TitlebarBreadcrumbsService implements ITitlebarBreadcrumbsService {
	declare readonly _serviceBrand: undefined;
	private readonly providers = observableValue<readonly { provider: TitlebarBreadcrumbsProvider; matches: IObservable<boolean>; }[]>(this, []);
	readonly activeProvider = derived(reader => {
		for (const { provider, matches } of this.providers.read(reader)) {
			if (matches.read(reader) && provider.path.read(reader)) return provider;
		}
		return undefined;
	});

	constructor(@IContextKeyService private readonly contexts: IContextKeyService) { }

	registerProvider(provider: TitlebarBreadcrumbsProvider): IDisposable {
		const keys = provider.when.keys();
		const matches = observableFromEvent(this, listener => this.contexts.onDidChangeContext(event => {
			if (event.affectsSome(keys)) listener(event);
		}), () => this.contexts.contextMatchesRules(provider.when));
		const entry = { provider, matches };
		this.providers.set([entry, ...this.providers.get()], undefined);
		return toDisposable(() => this.providers.set(this.providers.get().filter(item => item !== entry), undefined));
	}
}
