import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { IChatToolInvocation } from '../../../contrib/chat/common/chatService/chatService.js';
import { ChatContentMarkdownRenderer } from '../../../contrib/chat/browser/widget/chatContentMarkdownRenderer.js';
import { ChatConfirmationWidget } from '../../../contrib/chat/browser/widget/chatContentParts/chatConfirmationWidget.js';
import { bindChatDisclosure, installChatDisclosureListeners } from '../../../contrib/chat/browser/widget/chatContentParts/chatDisclosure.js';
import { ChatTodoListWidget } from '../../../contrib/chat/browser/widget/chatContentParts/chatTodoListWidget.js';
import { getToolGroupSummary } from '../../../contrib/chat/browser/widget/chatContentParts/chatToolGroupSummary.js';
import { ChatToolProgressSubPart } from '../../../contrib/chat/browser/widget/chatContentParts/toolInvocationParts/chatToolProgressPart.js';
import { isolatedOpener } from './fixtureServices.js';
import { defineComponentFixture, definePlayground, defineThemedFixtureGroup } from './fixtureUtils.js';

const widget = 'src/ash/workbench/contrib/chat/browser/widget/';
const parts = widget + 'chatContentParts/';

function markdownServices(store: DisposableStore): InstantiationService {
	const services = store.add(new InstantiationService());
	services.registerInstance(IMarkdownRendererService, new MarkdownRendererService(isolatedOpener));
	return services;
}

function invocation(name: string, state: string): IChatToolInvocation {
	const ids = { turnId: 'review', toolCallId: name };
	const failed = state === 'failed';
	return {
		call: { ...ids, type: 'toolCall', itemId: name, name, argumentsJson: '{}' },
		result: failed || state === 'completed' ? { ...ids, type: 'toolResult', itemId: name + '-result', text: failed ? '1 failed · focus order' : '12 passed', isError: failed } : undefined,
		output: [], stopped: state === 'stopped', executionStarted: true,
	};
}

function mountTool(container: HTMLElement, store: DisposableStore, item: IChatToolInvocation): void {
	const doc = container.ownerDocument;
	const tool = store.add(new ChatToolProgressSubPart(doc));
	tool.render(item);
	container.append(tool.domNode);
	const log = h(doc, 'pre', { attributes: { 'aria-label': 'Command output' } }, item.result?.text ?? (item.stopped ? 'Cancelled' : 'Running…'));
	tool.domNode.append(log);
}

export default defineThemedFixtureGroup({ path: 'agent/' }, {
	ToolCall: definePlayground({
		source: parts + 'toolInvocationParts/chatToolProgressPart.ts',
		description: 'Inspect the same tool summary before completion, after cancellation and after a result. Output is a local text sample.',
		keyboard: 'Focus the summary and press Space or Enter to reveal output.',
		controls: { state: ['running', 'completed', 'failed', 'stopped'] },
		create: ({ state }) => ({
			example: `const tool = store.add(new ChatToolProgressSubPart(container.ownerDocument));
installChatDisclosureListeners(store, container);
tool.render(invocation); // ${state}
container.append(tool.domNode);`,
			mount: ({ container, disposableStore }) => {
				installChatDisclosureListeners(disposableStore, container);
				mountTool(container, disposableStore, invocation('pnpm test', state));
			},
		}),
	}),
	ToolGroup: defineComponentFixture({
		source: parts + 'chatToolGroupSummary.ts',
		description: 'Expand a group to mount tool summaries and their command output. Collapsing disposes the nested controls.',
		render: ({ container, disposableStore: store }) => {
			const doc = container.ownerDocument;
			const items = [invocation('pnpm check', 'completed'), invocation('pnpm test', 'failed')];
			const content = h(doc, 'div');
			const details = h(doc, 'details', {}, h(doc, 'summary', getToolGroupSummary(items)), content);
			container.append(details);
			installChatDisclosureListeners(store, container);
			const children = store.add(new DisposableStore());
			bindChatDisclosure(store, details, open => {
				children.clear();
				content.replaceChildren();
				if (open) for (const item of items) mountTool(content, children, item);
			});
			return [container];
		},
	}),
	Approval: defineComponentFixture({
		source: parts + 'chatConfirmationWidget.ts',
		description: 'Waiting for confirmation. Both actions end the local demo without executing a command.',
		keyboard: 'Enter on Approve submits the form. Cancel declines the request.',
		render: ({ container, disposableStore }) => {
			const doc = container.ownerDocument;
			const form = disposableStore.add(new ChatConfirmationWidget(doc));
			const finish = async (message: string) => {
				const output = h(doc, 'output', { attributes: { tabindex: '-1' } }, message);
				form.domNode.replaceWith(output);
				form.dispose();
				output.focus();
			};
			form.domNode.append(h(doc, 'strong', 'Allow this command?'), h(doc, 'code', 'pnpm test'));
			form.setActions('Cancel', 'Approve', () => finish('Cancelled'), () => finish('Approved'));
			container.append(form.domNode);
			return [container];
		},
	}),
	Plan: defineComponentFixture({
		source: parts + 'chatTodoListWidget.ts',
		description: 'One plan, three step states, with the chat Markdown renderer.',
		render: ({ container, disposableStore: store }) => {
			const plan = store.add(markdownServices(store).createInstance(ChatTodoListWidget, container.ownerDocument, undefined));
			plan.render({
				explanation: 'Check **keyboard navigation** before shipping.', steps: [
					{ step: 'Reproduce focus loss', status: 'completed' }, { step: 'Update menu styles', status: 'inProgress' }, { step: 'Run the browser suite', status: 'pending' },
				]
			});
			container.append(plan.domNode);
			return [container];
		},
	}),
	StreamingMessage: defineComponentFixture({
		source: widget + 'chatContentMarkdownRenderer.ts',
		description: 'Replay a fixed Markdown message one fragment at a time. The host releases the previous render and cancels pending work on disposal.',
		render: ({ container, disposableStore: store }) => {
			const doc = container.ownerDocument;
			const renderer = store.add(markdownServices(store).createInstance(ChatContentMarkdownRenderer));
			const article = h(doc, 'article');
			const fragments = ['The **menu**', ' now keeps focus.', '\n\n- Open the menu', '\n- Press `Escape`', '\n- Check the trigger'];
			const current = store.add(new MutableDisposable());
			container.append(article);
			const draw = (count: number) => {
				current.clear();
				current.value = renderer.render({ value: fragments.slice(0, count).join('') }, {}, article);
			};
			draw(fragments.length);
			let timer: ReturnType<typeof setTimeout> | undefined;
			const replay = store.add(new Button(container, { ...defaultButtonStyles, label: 'Replay message', presentation: 'secondary' }));
			store.add(replay.onDidClick(() => {
				clearTimeout(timer);
				let count = 0;
				const next = () => {
					draw(++count);
					if (count < fragments.length) timer = setTimeout(next, 160);
				};
				next();
			}));
			store.add(toDisposable(() => clearTimeout(timer)));
			return [container];
		},
	}),
	Diff: defineComponentFixture({
		source: parts + 'chatDiffBlockPart.ts',
		description: 'Review the unified diff source for one changed file. The read-only source view requires no editor or workspace.',
		render: async ({ container, disposableStore: store }) => {
			const { MarkdownDiffBlockPart, parseUnifiedDiff } = await import('../../../contrib/chat/browser/widget/chatContentParts/chatDiffBlockPart.js');
			const { ChatEditPillElement } = await import('../../../contrib/chat/browser/widget/chatContentParts/chatEditPillElement.js');
			const services = store.add(new InstantiationService());
			const doc = container.ownerDocument;
			const preview = store.add(new MutableDisposable<InstanceType<typeof MarkdownDiffBlockPart>>());
			const pill = store.add(services.createInstance(ChatEditPillElement, doc, () => { }));
			const source = '@@ -1 +1 @@\n-const gap = 2;\n+const gap = 0;';
			pill.render({
				id: 'file', path: 'menu.ts', additions: 1, deletions: 1, review: () => {
					if (preview.value) {
						preview.value.element.remove();
						preview.clear();
					} else {
						const diff = services.createInstance(MarkdownDiffBlockPart, doc, () => { });
						const { before, after } = parseUnifiedDiff(source);
						diff.render({ source, languageId: 'typescript', beforeContent: before, afterContent: after });
						preview.value = diff;
						container.append(diff.element);
					}
					pill.item.querySelector('button')!.setAttribute('aria-expanded', String(!!preview.value));
				}
			});
			pill.item.querySelector('button')!.setAttribute('aria-expanded', 'false');
			container.append(h(doc, 'ul', { className: 'ash-chat-changed-file-list' }, pill.item));
			return [container];
		},
	}),
});
