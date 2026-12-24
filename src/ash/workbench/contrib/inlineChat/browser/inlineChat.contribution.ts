import { EditorContributionInstantiation, registerEditorContribution } from '../../../../editor/browser/editorExtensions.js';
import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IInlineChatSessionService } from '../common/inlineChat.js';
import { InlineChatAffordance } from './inlineChatAffordance.js';
import { InlineChatController } from './inlineChatController.js';
import { InlineChatSessionService } from './inlineChatSessionServiceImpl.js';
import './inlineChatActions.js';

registerSingleton(IInlineChatSessionService, InlineChatSessionService, InstantiationType.Delayed);
registerEditorContribution(InlineChatController.ID, InlineChatController, EditorContributionInstantiation.Lazy);
registerEditorContribution({
	id: 'editor.contrib.inlineChatAffordance',
	install: context => {
		if (context.kind === 'text') return context.instantiationService.createInstance(InlineChatAffordance, context.editor);
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration<'off' | 'editor'>({
	key: 'inlineChat.affordance', defaultValue: 'off', agentsWindow: { default: 'editor' }, scope: ConfigurationScope.APPLICATION,
	schema: { type: 'string', enum: ['off', 'editor'] },
	parse: value => {
		if (value === 'off' || value === 'editor') return value;
		throw new TypeError('Invalid inline chat affordance');
	},
	setting: {
		valueType: 'select',
		get title() { return localize('inlineChat.affordance', 'Inline Chat shortcut'); },
		get description() { return localize('inlineChat.affordanceDescription', 'Show a button next to selected text to start Inline Chat.'); },
		options: [
			{ value: 'off', get label() { return localize('inlineChat.off', 'Off'); } },
			{ value: 'editor', get label() { return localize('inlineChat.editor', 'In the editor'); } },
		],
	},
});
