import { throwIfCancelled, CancellationTokenSource, CancellationToken } from '../../../../../../../base/common/cancellation.js';
import { raceCancellationError } from '../../../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../../../base/common/errors.js';
import { Disposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../../../base/common/uuid.js';
import { createCompletionRequest, type CompletionProviderRegistrationOptions, LanguageCompletionProviderRegistration, LanguageCompletionProviderRequest, CompletionCandidateList } from '../../../../../../../editor/common/languages.js';
import { ILanguageFeaturesService } from '../../../../../../../editor/common/services/languageFeatures.js';
import type { ITextModel } from '../../../../../../../editor/common/model.js';
import type { AgentHostInputCompletionRequest } from '../../../../../../../platform/agentHost/common/agent.js';
import type { IWorkspace } from '../../../../../../../platform/workspace/common/workspace.js';
import { CHAT_INPUT_LANGUAGE_ID } from './chatInputCompletions.js';
import { isAtTriggerCharacterToken } from './chatInputCompletionUtils.js';

export function createHostCompletionRequest(
	text: string, offset: number, workspace: IWorkspace, context: Pick<AgentHostInputCompletionRequest, 'sessionId' | 'threadId'>,
): AgentHostInputCompletionRequest {
	return {
		text, offset, ...context,
		directories: workspace.folders.map(folder => ({ resource: folder.uri, target: { type: 'workspace', dirId: folder.id } })),
	};
}

/** Registers host-backed candidates for one input model and its current draft lifetime. */
export abstract class AgentHostInputCompletionsBase extends Disposable {
	private readonly lifetime = new AbortController();
	private readonly providerId = `ash.chat.agentHost.${generateUuid()}`;
	private readonly registration: LanguageCompletionProviderRegistration;

	constructor(
		protected readonly model: ITextModel,
		protected readonly currentLifecycle: () => AbortSignal,
		private readonly isEnabled: () => boolean,
		languageFeatures: ILanguageFeaturesService,
	) {
		super();
		this.registration = this._register(languageFeatures.completionProvider.registerGroup([]));
		this._register(toDisposable(() => this.lifetime.abort()));
	}

	protected registerProvider(provider: Omit<CompletionProviderRegistrationOptions, 'id' | 'languageIds'>): void {
		this.registration.replace([{
			...provider,
			triggerCharacters: provider.triggerCharacters,
			id: this.providerId,
			languageIds: [CHAT_INPUT_LANGUAGE_ID],
			provideCompletionItems: (document, position, context, signal) => {
				const request = createCompletionRequest(document, position, context);
				return this.provide(request, signal, provider);
			},
			executeCompletionCommand: async (request, signal) => {
				if (!this.isCurrentInput(request.resource?.toString())) {
					return;
				}
				try {
					using source = CancellationTokenSource.fromAbortSignal(AbortSignal.any([this.currentLifecycle(), this.lifetime.signal]));
					using listener = signal.onCancellationRequested(() => source.cancel());
					throwIfCancelled(signal);
					await provider.executeCompletionCommand?.(request, source.token);
				} catch (error) {
					if (!isCancellationError(error)) {
						throw error;
					}
				}
			},
		}]);
	}

	private isCurrentInput(resource: string | undefined): boolean {
		return !this.isDisposed && !this.model.isDisposed() && this.isEnabled() && resource === this.model.uri.toString();
	}

	private async provide(
		request: LanguageCompletionProviderRequest,
		token: CancellationToken,
		provider: Omit<CompletionProviderRegistrationOptions, 'id' | 'languageIds'>,
	): Promise<CompletionCandidateList | undefined> {
		if (!this.isCurrentInput(request.resource?.toString()) || this.model.getVersionId() !== request.snapshot.version
			|| !isAtTriggerCharacterToken(this.model, request.position, provider.triggerCharacters ?? [])) {
			return undefined;
		}
		const draft = this.currentLifecycle();
		using source = CancellationTokenSource.fromAbortSignal(AbortSignal.any([draft, this.lifetime.signal]));
		using listener = token.onCancellationRequested(() => source.cancel());
		throwIfCancelled(token);
		const cancellation = source.token;
		try {
			const result = await raceCancellationError(Promise.resolve(provider.provideCompletionItems(this.model, request.position, request.context, cancellation)), cancellation);
			if (cancellation.isCancellationRequested || draft !== this.currentLifecycle() || !this.isCurrentInput(request.resource?.toString()) || this.model.getVersionId() !== request.snapshot.version) {
				return undefined;
			}
			return result ?? undefined;
		} catch (error) {
			if (cancellation.isCancellationRequested || isCancellationError(error)) {
				return undefined;
			}
			throw error;
		}
	}
}
