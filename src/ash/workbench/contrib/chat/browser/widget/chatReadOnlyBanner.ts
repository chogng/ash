import './media/chatReadOnlyBanner.css';
import { h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';

export interface ChatReadOnlyNotice {
	readonly message: string;
	readonly action?: { readonly label: string; readonly run: () => Promise<void>; };
}

/** Only host actions render here. Provider data never supplies commands or markup. */
export class ChatReadOnlyBanner extends Disposable {
	readonly domNode: HTMLElement;
	private readonly action: Button;
	private readonly message: HTMLElement;
	private notice?: ChatReadOnlyNotice;
	private busy = false;

	constructor(document: Document, private readonly report: (error: unknown) => void) {
		super();
		this.domNode = h(document, 'div', { className: 'ash-chat-readonly-banner' });
		this.domNode.tabIndex = -1;
		this.domNode.hidden = true;
		appendIcon(Lxicon.lock, this.domNode);
		this.message = h(document, 'span', { className: 'ash-chat-readonly-message', attributes: { role: 'status' } });
		this.domNode.append(this.message);
		this.action = this._register(new Button(this.domNode, {
			...defaultButtonStyles,
			label: '',
			presentation: 'secondary',
			size: 'small',
			onClick: () => { void this.run(); },
		}));
	}

	get visible(): boolean { return !this.domNode.hidden; }

	render(notice: ChatReadOnlyNotice | undefined): void {
		this.notice = notice;
		this.domNode.hidden = !notice;
		this.message.textContent = notice?.message ?? '';
		this.action.label = notice?.action?.label ?? '';
		this.action.element.hidden = !notice?.action;
		this.action.enabled = !!notice?.action && !this.busy;
		this.domNode.setAttribute('aria-busy', String(this.busy));
	}

	focus(): void {
		if (this.action.enabled) this.action.focus();
		else this.domNode.focus();
	}

	private async run(): Promise<void> {
		if (!this.notice?.action || this.busy) return;
		this.busy = true;
		this.render(this.notice);
		try {
			await this.notice.action.run();
		} catch (error) {
			if (!this.isDisposed) this.report(error);
		} finally {
			this.busy = false;
			if (!this.isDisposed) this.render(this.notice);
		}
	}
}
