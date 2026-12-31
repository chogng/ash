import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import type { Selection } from '../../../../editor/common/core/selection.js';
import type { LanguageSelector } from '../../../../editor/common/languageSelector.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export interface IShareableItem {
	readonly resourceUri: URI;
	readonly selection?: Selection;
}

export interface IShareProvider {
	readonly id: string;
	readonly label: string;
	readonly priority: number;
	readonly selector: LanguageSelector;
	/** Check availability without publishing or prompting the user. */
	prepareShare?(item: IShareableItem, token: CancellationToken): PromiseLike<boolean | undefined>;
	provideShare(item: IShareableItem, token: CancellationToken): PromiseLike<URI | string | undefined>;
}

export const IShareService = createDecorator<IShareService>('shareService');

export interface IShareService {
	readonly _serviceBrand: undefined;
	registerShareProvider(provider: IShareProvider): IDisposable;
	provideShare(item: IShareableItem, token: CancellationToken): Promise<URI | string | undefined>;
}
