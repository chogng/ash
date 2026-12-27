import type { ITextModel } from '../../../../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../../../../editor/common/services/languageFeatures.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../../common/contributions.js';
import { IChatSessionsService } from '../../../../common/chatSessionsService.js';
import { CHAT_QUESTION_ANSWER_SCHEME, getChatQuestionAnswerSessionResource } from '../../chatContentParts/chatQuestionAnswerEditor.js';
import { AgentHostInputCompletionsBase } from './agentHostInputCompletionsBase.js';

/** Answers use the session in the model URI and accept only plain text edits. */
export class AgentHostQuestionAnswerCompletions extends AgentHostInputCompletionsBase<void> {
	static readonly ID = 'workbench.contrib.agentHostQuestionAnswerCompletions';

	constructor(
		@ILanguageFeaturesService languageFeatures: ILanguageFeaturesService,
		@IChatSessionsService sessions: IChatSessionsService,
	) {
		super(languageFeatures, sessions, CHAT_QUESTION_ANSWER_SCHEME);
	}

	protected override _resolveContext(model: ITextModel) {
		const sessionResource = getChatQuestionAnswerSessionResource(model.uri);
		return sessionResource && { sessionResource, context: undefined };
	}
}

registerWorkbenchContribution2(AgentHostQuestionAnswerCompletions.ID, AgentHostQuestionAnswerCompletions, WorkbenchPhase.Eventually);
