import { raceCancellation } from '../../../../base/common/async.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { basenameOrAuthority, extUri } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { score } from '../../../../editor/common/languageSelector.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import type { IShareableItem, IShareProvider, IShareService } from '../common/share.js';

export const ShareProviderCountContext = new RawContextKey<number>('shareProviderCount', 0);

interface Registration {
	readonly provider: IShareProvider;
	readonly lifetime: CancellationTokenSource;
}

export class ShareService extends Disposable implements IShareService {
	declare readonly _serviceBrand: undefined;
	private readonly providers = new Map<string, Registration>();
	private readonly providerCount;

	constructor(
		@IContextKeyService context: IContextKeyService,
		@ICodeEditorService private readonly editors: ICodeEditorService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
	) {
		super();
		this.providerCount = ShareProviderCountContext.bindTo(context);
		this._register(toDisposable(() => {
			for (const { lifetime } of this.providers.values()) lifetime.dispose(true);
			this.providers.clear();
			this.providerCount.reset();
		}));
	}

	registerShareProvider(provider: IShareProvider): IDisposable {
		this.assertNotDisposed();
		const { id } = provider;
		if (!id || this.providers.has(id)) throw new Error(`Missing or duplicate share provider ID: ${id}`);
		const lifetime = new CancellationTokenSource();
		this.providers.set(id, { provider, lifetime });
		this.providerCount.set(this.providers.size);
		return toDisposable(() => {
			if (!this.providers.delete(id)) return;
			this.providerCount.set(this.providers.size);
			lifetime.dispose(true);
		});
	}

	async provideShare(item: IShareableItem, token: CancellationToken): Promise<URI | string | undefined> {
		if (token.isCancellationRequested || !this.providers.size) return;
		const model = this.editors.getActiveCodeEditor()?.getModel();
		const language = model && extUri.isEqual(model.uri, item.resourceUri) ? model.getLanguageId() : '';
		const matches = [...this.providers.values()].filter(({ provider }) =>
			score(provider.selector, item.resourceUri, language, true, undefined, undefined) > 0);
		const ready = await Promise.all(matches.map(async entry => {
			const { provider } = entry;
			const prepare = provider.prepareShare;
			return !prepare || this.invoke(entry, token, request => prepare.call(provider, item, request));
		}));
		const candidates = matches.filter((entry, index) => ready[index] && !entry.lifetime.token.isCancellationRequested)
			.sort((a, b) => a.provider.priority - b.provider.priority);
		if (token.isCancellationRequested || !candidates.length) return;
		const selected = candidates.length === 1 ? candidates[0] : (await this.quickInput.pick(
			candidates.map(entry => ({ label: entry.provider.label, entry })),
			{ sortByLabel: false, placeHolder: localize('share.choose', 'Choose how to share {0}', basenameOrAuthority(item.resourceUri)) }, token,
		))?.entry;
		if (selected) return this.invoke(selected, token, request => selected.provider.provideShare(item, request));
	}

	private async invoke<T>(entry: Registration, token: CancellationToken, run: (request: CancellationToken) => PromiseLike<T>): Promise<T | undefined> {
		if (token.isCancellationRequested || entry.lifetime.token.isCancellationRequested) return;
		using request = new CancellationTokenSource(token);
		using listener = entry.lifetime.token.onCancellationRequested(() => request.cancel());
		const result = await raceCancellation(Promise.resolve(run(request.token)), request.token);
		return request.token.isCancellationRequested ? undefined : result;
	}
}
