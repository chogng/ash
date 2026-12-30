import { localize } from '../../../../nls.js';
import { registerAction2 } from '../../../../platform/actions/common/actions.js';
import { EditorPaneMatch } from '../../../browser/parts/editor/editorPane.js';
import { registerEditorPane } from '../../../browser/editor.js';
import { editorFactoryRegistry } from '../../../common/editor.js';
import { OpenAgentSessionsWelcomeAction } from '../../chat/browser/actions/chatGettingStarted.js';
import { AgentSessionsWelcomePage, AgentSessionsWelcomeInputSerializer } from './agentSessionsWelcome.js';
import { AgentSessionsWelcomeInput } from './agentSessionsWelcomeInput.js';

editorFactoryRegistry.registerStaticEditorSerializer(new AgentSessionsWelcomeInputSerializer());
registerEditorPane({
	id: AgentSessionsWelcomePage.ID,
	startupInputTypeId: AgentSessionsWelcomeInput.TYPE_ID,
	name: localize('agentSessionsWelcome.title', 'Agent Sessions Welcome'),
	canOpen: input => input instanceof AgentSessionsWelcomeInput ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(AgentSessionsWelcomePage),
});

registerAction2(OpenAgentSessionsWelcomeAction);
