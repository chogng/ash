import '../../contrib/chat/browser/widget/media/nativeChatList.css';
import '../../../workbench/contrib/chat/browser/widget/media/chatListWidget.css';
import { ChatErrorContentPart } from '../../../workbench/contrib/chat/browser/widget/chatContentParts/chatErrorContentPart.js';
import { ChatQuotaExceededPart } from '../../../workbench/contrib/chat/browser/widget/chatContentParts/chatQuotaExceededPart.js';
import { defineComponentFixture, defineThemedFixtureGroup } from '../../../workbench/test/browser/componentFixtures/fixtureUtils.js';

function recovery(Part: typeof ChatErrorContentPart, item: ConstructorParameters<typeof ChatErrorContentPart>[1]) {
	return defineComponentFixture({
		source: 'src/ash/workbench/contrib/chat/browser/widget/chatContentParts/' + (Part === ChatErrorContentPart ? 'chatErrorContentPart.ts' : 'chatQuotaExceededPart.ts'),
		render: ({ container, disposableStore }) => {
			const article = document.createElement('article');
			article.className = 'ash-native-chat-item ash-native-chat-item-turnError error';
			const result = document.createElement('output');
			container.append(article, result);
			disposableStore.add(new Part(article, item, 'ash-native-chat', action => {
				result.value = `Selected action · ${action.label}`;
			}));
			return [container];
		},
	});
}

export default defineThemedFixtureGroup({ path: 'agent/ChatRecovery/' }, {
	ConnectionLost: recovery(ChatErrorContentPart, {
		detail: 'The connection closed before the response finished.',
		action: { type: 'retry', label: 'Retry', turnId: 'fixture-turn' },
	}),
	UsageLimit: recovery(ChatQuotaExceededPart, {
		detail: 'This model has reached its usage limit. Choose another model to continue the conversation.',
		action: { type: 'chooseModel', label: 'Choose model' },
		secondaryAction: { type: 'openModelSettings', label: 'Open model settings' },
	}),
});
