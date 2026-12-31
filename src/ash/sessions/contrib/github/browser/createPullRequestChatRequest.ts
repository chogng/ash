import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { sessionsPullRequestInstructions } from '../../../../workbench/services/sessions/common/configuration.js';
import { IChatService } from '../../../../workbench/services/chat/common/chatService.js';
import type { ISession, IChat } from '../../../../workbench/services/sessions/common/session.js';
import type { ISessionPullRequestChatOptions, ISessionPullRequestCreation } from '../../../../workbench/contrib/sessions/common/pullRequestCreation.js';

class UncertainChatRequestError extends Error {
	constructor(error: unknown) {
		super(localize('sessions.changes.prAgentUncertain', 'The agent request could not be confirmed. Check the initiating session before sending it again.'), { cause: error });
	}
}

/** Submits to the initiating Thread through the ordinary Turn/queue permission path. */
export class CreatePullRequestChatRequest {
	constructor(
		@ISessionsManagementService private readonly management: ISessionsManagementService,
		@IChatService private readonly chatService: IChatService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) { }

	public static isSubmissionUncertain(error: unknown): boolean { return error instanceof UncertainChatRequestError; }

	public async send(session: ISession, options: ISessionPullRequestChatOptions, creation: ISessionPullRequestCreation, chat: IChat): Promise<void> {
		if (!creation.prepareChatRequest) { throw new Error(localize('sessions.changes.prAgentUnavailable', 'This repository cannot prepare a pull request request for the agent.')); }
		const { thread } = await this.chatService.readThread(session.sessionId, chat.threadId);
		if (session.isArchived.get() === true || thread.status === 'archived') { throw new Error(localize('sessions.changes.prReadOnly', 'Cannot send a pull request request to an archived session.')); }
		const commandId = options.agentMerge && !options.draft ? generateUuid() : undefined;
		const message = createPullRequestMessage(options, this.configuration.getValue<string>(sessionsPullRequestInstructions));
		const publish = this.configuration.getValue<boolean>('git.alwaysPushWithLease')
			? localize('sessions.changes.prAgentPushWithLease', 'If the tracked source branch needs to be pushed, use {0}.', 'git push --force-with-lease')
			: '';
		const text = await creation.prepareChatRequest(publish ? `${message}\n\n${publish}` : message, options, commandId);
		// The ordinary input journal retains context attachments for both immediate and queued turns.
		const request = {
			version: 1, ...options.expectedContext, draft: options.draft, title: options.title,
			description: options.description, agentMerge: options.draft ? undefined : options.agentMerge, autoMergeMethod: options.draft ? undefined : options.autoMergeMethod
		};
		const contexts = [{ name: localize('sessions.changes.prRequestMetadata', 'Pull request parameters'), content: JSON.stringify(request) }];
		const submission = { expectedSequence: thread.sequence, text, contexts, ...(commandId && { commandId }) };
		const active = thread.turns.some(turn => !['completed', 'failed', 'interrupted'].includes(turn.status));
		try {
			await this.management.sendRequest(session, chat, { ...submission, requestAction: options.draft ? 'createDraftPullRequest' : 'createPullRequest', delivery: active ? 'queue' : undefined });
		} catch (error) {
			// The Turn contract does not distinguish a rejected command from a lost reply.
			// Never invite a retry that could enqueue the same request twice.
			throw new UncertainChatRequestError(error);
		}
	}
}

export function createPullRequestMessage(options: ISessionPullRequestChatOptions, instructions = ''): string {
	const context = options.expectedContext;
	return [
		options.draft ? localize('sessions.changes.prAgentDraft', 'Create a draft pull request and leave it in draft.') : localize('sessions.changes.prAgentReady', 'Create a pull request ready for review.'),
		localize('sessions.changes.prAgentContext', 'Use repository {0} in {1}, source branch {2}, and target branch {3}. If the repository or branch has changed, stop and ask me to review the context.', context.repository, context.workingDirectory, context.branchName, context.baseBranchName),
		options.title
			? localize('sessions.changes.prAgentTitle', 'Use this title: {0}', options.title)
			: localize('sessions.changes.prAgentGenerateTitle', 'Generate a title that summarizes the changes.'),
		options.description
			? localize('sessions.changes.prAgentDescription', 'Use this description:\n{0}', options.description)
			: localize('sessions.changes.prAgentGenerateDescription', 'Generate a description that summarizes the changes.'),
		...((!options.title || !options.description) && instructions.trim() ? [
			localize('sessions.changes.prAgentInstructions', 'Follow these user instructions for the title or description you generate:\n{0}', instructions),
		] : []),
		localize('sessions.changes.prAgentPublish', 'Review the changes, commit the intended files, and push the source branch as needed. Follow the ordinary permission and approval requirements.'),
		localize('sessions.changes.prRecordArtifact', 'After creation, use {0} to record the actual pull request in this session.', 'record_pull_request_artifact'),
		options.autoMergeMethod && !options.draft
			? localize('sessions.changes.prAgentAuto', 'Enable GitHub auto-merge using {0}. Wait for required checks and approvals; do not bypass them.', options.autoMergeMethod)
			: localize('sessions.changes.prAgentManual', 'Do not merge the pull request or enable auto-merge.'),
	].join('\n\n');
}
