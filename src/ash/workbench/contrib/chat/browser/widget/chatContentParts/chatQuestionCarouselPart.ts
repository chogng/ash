import { addDisposableListener, h } from '../../../../../../base/browser/dom.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import type { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import type { AgentInteractionDecision, RequestUserInput } from '../../../../../../platform/agentHost/common/agent.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ChatConfirmationWidget } from './chatConfirmationWidget.js';
import { ChatQuestionAnswerEditor, type ChatQuestionAnswerDraft } from './chatQuestionAnswerEditor.js';
import './media/chatQuestionCarousel.css';

/** Presents the current request and borrows the draft retained by the originating input. */
export class ChatQuestionCarouselPart extends Disposable {
	readonly domNode: HTMLFormElement;
	readonly answerEditors: ChatQuestionAnswerEditor[] = [];

	constructor(
		overflowWidgetsDomNode: HTMLElement,
		request: RequestUserInput,
		sessionResource: URI | undefined,
		fields: Map<string, ChatQuestionAnswerDraft>,
		resolve: (response: AgentInteractionDecision) => Promise<void>,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const document = overflowWidgetsDomNode.ownerDocument;
		const form = this._register(new ChatConfirmationWidget(document));
		this.domNode = form.domNode;
		this.domNode.classList.add('ash-chat-questions');
		const answers = request.questions.map(question => {
			const { id, options, required } = question;
			const saved = fields.get(id);
			const prompt = question.header && question.header !== question.question
				? localize('chat.interaction.questionPrompt', '{0} — {1}', question.header, question.question)
				: question.question;
			const container = h(document, 'div', { className: 'ash-chat-question-answer' });
			container.dataset.questionId = id;
			this.domNode.append(container);
			const createEditor = (host: HTMLElement, ariaLabel: string, required: boolean) => {
				const editor = this._register(instantiation.createInstance(ChatQuestionAnswerEditor, host, {
					ariaLabel, initialValue: saved?.text, required, validation: question.validation, sessionResource, overflowWidgetsDomNode,
				}));
				this.answerEditors.push(editor);
				this._register(editor.onDidPressEnter(() => this.domNode.requestSubmit()));
				return editor;
			};
			if (!options?.length) {
				const editor = createEditor(container, prompt, required);
				this._register(editor.onDidChangeValue(text => fields.set(id, { text })));
				return { id, editor };
			}

			const select = h(document, 'select', { properties: { name: id, required } });
			const unanswered = required ? localize('chat.interaction.chooseAnswer', 'Choose an answer') : localize('chat.interaction.unanswered', 'No answer');
			select.append(h(document, 'option', { properties: { value: '', disabled: required } }, unanswered));
			for (const option of options) {
				const label = option.description && option.description !== option.label
					? localize('chat.interaction.optionDescription', '{0} — {1}', option.label, option.description)
					: option.label;
				select.append(h(document, 'option', { properties: { value: option.label } }, label));
			}
			container.append(h(document, 'label', h(document, 'span', { className: 'ash-chat-question-prompt' }, prompt), select));
			let editor: ChatQuestionAnswerEditor | undefined;
			const custom = question.allowFreeForm ? h(document, 'option', localize('chat.interaction.customOption', 'Enter a custom answer')) : undefined;
			if (custom) select.append(custom);
			select.selectedIndex = Math.min(saved?.choice ?? 0, select.length - 1);
			if (custom) {
				const field = h(document, 'div');
				container.append(field);
				editor = createEditor(field, localize('chat.interaction.customAnswer', 'Custom answer for {0}', prompt), true);
				this._register(editor.onDidPressUpAtStart(() => select.focus()));
				const update = () => { field.hidden = !custom.selected; };
				update();
				this._register(addDisposableListener(select, 'change', update));
			}
			const save = () => fields.set(id, { choice: select.selectedIndex, text: editor?.value ?? '' });
			this._register(addDisposableListener(select, 'change', save));
			if (editor) this._register(editor.onDidChangeValue(save));
			return { id, select, custom, editor };
		});
		form.setActions(
			localize('chat.interaction.cancelQuestion', 'Cancel question'),
			localize('chat.interaction.submit', 'Submit answers'),
			() => resolve({ type: 'cancelUserInput' }),
			() => {
				const entries: [string, { value: string }][] = [];
				for (const { id, select, custom, editor } of answers) {
					const active = !select || custom?.selected ? editor : undefined;
					if (active && !active.reportValidity()) return Promise.resolve();
					const value = active?.value ?? select?.value;
					if (value) entries.push([id, { value }]);
				}
				return resolve({ type: 'userInput', response: { answers: Object.fromEntries(entries) } });
			},
		);
	}
}
