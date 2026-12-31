import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isRecord } from '../../../../base/common/types.js';
import type { IExtensionBackendApi } from '../../../../platform/extensions/common/extensionBackendApi.js';
import type { JsonValue } from '../../../../platform/extensions/common/extensionHostApi.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export const ISessionsExtensionBackend = createServiceIdentifier<SessionsExtensionBackend>('sessionsExtensionBackend');

type GitOperation =
	| { readonly action: 'initializeRepository'; readonly dirId: string; }
	| { readonly action: 'checkoutPullRequest' | 'commit'; readonly repositoryId: string; };

/** Observe the Git extension's confirmed requests, after its prompts and before the RPC settles. */
export class SessionsExtensionBackend extends Disposable implements IExtensionBackendApi {
	declare readonly _serviceBrand: undefined;
	private readonly invoked = this._register(new Emitter<GitOperation>());
	readonly onDidInvokeGitOperation = this.invoked.event;

	constructor(private readonly backend: IExtensionBackendApi) { super(); }

	request(method: string, params: JsonValue, signal: AbortSignal): Promise<JsonValue> {
		const result = this.backend.request(method, params, signal);
		if (signal.aborted || !method.startsWith('git/') || !isRecord(params)) return result;

		// Keep command contents, commit messages and branch names inside the extension boundary.
		if (method === 'git/init' && typeof params.dirId === 'string' && typeof params.initialBranch === 'string') {
			this.invoked.fire({ action: 'initializeRepository', dirId: params.dirId });
		} else if (typeof params.repositoryId === 'string') {
			if (method === 'git/commit' && typeof params.message === 'string') {
				this.invoked.fire({ action: 'commit', repositoryId: params.repositoryId });
			} else if (method === 'git/command' && isRecord(params.command) && params.command.kind === 'fetchAndCheckout'
				&& typeof params.command.reference === 'string' && /^refs\/pull\/[1-9]\d*\/head$/.test(params.command.reference)) {
				this.invoked.fire({ action: 'checkoutPullRequest', repositoryId: params.repositoryId });
			}
		}
		return result;
	}
}
