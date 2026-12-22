import { bindChatDisclosure, setChatDisclosureExpanded } from '../chatDisclosure.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { extUri, basename } from '../../../../../../../base/common/resources.js';
import type { FileSearchDirectory } from '../../../../../../../platform/search/common/fileSearch.js';
import { BaseChatToolInvocationSubPart } from './chatToolInvocationSubPart.js';
import type { IChatToolInvocation } from '../../../../common/chatService/chatService.js';
import { addDisposableListener, h } from '../../../../../../../base/browser/dom.js';
import { appendIcon } from '../../../../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../../../../base/common/lxicons.js';
import { localize } from '../../../../../../../nls.js';
import { getToolSpecificDataDescription } from '../../../accessibility/chatResponseAccessibleView.js';
import { activityIcon, getToolActivityPresentation } from '../chatToolGroupSummary.js';
import '../media/chatCollapsibleContentPart.css';

export interface ChatToolDisclosureState {
	readonly open: boolean;
	readonly userInteracted: boolean;
	readonly sections?: readonly [string, boolean][];
	readonly technical?: boolean;
	readonly scroll?: readonly [number, number][];
}

/** Owns the stable disclosure and summary; execution state is projected from transcript evidence. */
export class ChatToolProgressSubPart extends BaseChatToolInvocationSubPart<HTMLDetailsElement> {
	private userInteracted = false;
	public get hasUserInteracted(): boolean { return this.userInteracted; }
	public get disclosureState(): ChatToolDisclosureState {
		return { open: this.domNode.open, userInteracted: this.userInteracted, technical: this.technical?.open };
	}
	public restoreDisclosure(state: ChatToolDisclosureState): void {
		this.userInteracted = state.userInteracted;
		this.setExpanded(state.open);
		if (this.technical) setChatDisclosureExpanded(this.technical, !!state.technical);
	}
	public readonly summary: HTMLElement;
	private readonly statusIcon: HTMLElement;
	private readonly label: HTMLElement;
	private readonly target: HTMLElement;
	private readonly source: HTMLElement;
	private readonly fileLink: HTMLAnchorElement;
	public readonly technical?: HTMLDetailsElement;
	private openLink?: (href: string) => void;
	private readonly activity: HTMLElement;

	constructor(document: Document, grouped = false) {
		super(h(document, 'details'));
		this.domNode.className = 'ash-chat-tool-invocation';
		this.summary = h(document, 'summary');
		this.summary.setAttribute('aria-live', 'polite');
		this.summary.setAttribute('aria-atomic', 'true');
		this._register(addDisposableListener(this.summary, 'click', () => { this.userInteracted = true; }));
		this._register(addDisposableListener(this.domNode, 'focusin', event => {
			if (event.target !== this.summary) { this.userInteracted = true; }
		}));
		this._register(addDisposableListener(this.domNode, 'pointerdown', event => {
			if (!this.summary.contains(event.target as Node | null)) { this.userInteracted = true; }
		}));
		this.statusIcon = h(document, 'span');
		this.statusIcon.className = 'ash-chat-tool-status-icon';
		this.statusIcon.setAttribute('aria-hidden', 'true');
		this.label = h(document, 'span', { className: 'ash-chat-tool-action' });
		this.target = h(document, 'span', { className: 'ash-chat-tool-target' });
		this.fileLink = h(document, 'a', { className: 'ash-chat-tool-target' });
		this._register(addDisposableListener(this.fileLink, 'click', event => {
			event.preventDefault();
			event.stopPropagation();
			const href = this.fileLink.getAttribute('href');
			if (href) this.openLink?.(href);
		}));
		this.summary.append(this.statusIcon, this.label, this.target);
		this.source = h(document, 'p');
		this.source.className = 'ash-chat-tool-source';
		this.activity = h(document, 'pre');
		this.domNode.append(this.summary);
		if (grouped) {
			const summary = h(document, 'summary', {}, localize('chat.tool.technical', 'Technical details'));
			const technical = h(document, 'details', { className: 'ash-chat-tool-technical' }, summary, this.source, this.activity);
			bindChatDisclosure(this._store, technical, () => this.changedHeight.fire());
			this.technical = technical;
		} else this.domNode.append(this.source, this.activity);
		bindChatDisclosure(this._store, this.domNode, () => this.changedHeight.fire());
	}

	public setExpanded(open: boolean): void {
		setChatDisclosureExpanded(this.domNode, open);
	}

	public render(invocation: IChatToolInvocation): void {
		const { call, result } = invocation;
		const command = !!invocation.groupLabel && call.binding?.activity?.type === 'command';
		this.domNode.classList.toggle('ash-chat-tool-command', command);
		const { state, label, target = '' } = getToolActivityPresentation(invocation);
		// A collapsed script must not merge separate lines into one apparent command.
		const lineBreak = command ? target.search(/[\r\n]/u) : -1;
		this.setText(this.target, lineBreak < 0 ? target : target.slice(0, lineBreak) + '…');
		if (this.label.textContent !== label) {
			this.label.textContent = label;
		}
		if (this.domNode.dataset.state !== state) {
			// Keep the reading order in sync with the visual order, including corrected results.
			if (invocation.groupLabel && (state === 'failed' || this.domNode.dataset.state === 'failed')) {
				this.summary.insertBefore(this.target, state === 'failed' ? this.statusIcon : null);
			}
			this.domNode.dataset.state = state;
			this.domNode.setAttribute('aria-busy', String(state === 'pending' || state === 'running'));
			this.domNode.classList.toggle('running', state === 'running');
			this.statusIcon.replaceChildren();
			const icons = {
				pending: Lxicon.clockface,
				waitingForApproval: Lxicon.lock,
				waitingForPermissions: Lxicon.lock,
				waitingForUserInput: Lxicon.question,
				waitingForCapability: Lxicon.plug,
				running: Lxicon.play,
				completed: invocation.groupLabel ? activityIcon(invocation) : Lxicon.check,
				failed: Lxicon.error,
				stopped: Lxicon.stop,
			};
			appendIcon(icons[state], this.statusIcon);
		}
		this.domNode.classList.toggle('error', result?.isError === true);
		const sources = call.binding?.sourceChain.map(source => {
			switch (source.type) {
				case 'product': return localize('chat.tool.product', 'Product: {0}', source.component);
				case 'plugin': return localize('chat.tool.plugin', 'Plugin: {0} ({1})', source.pluginId, source.version);
				case 'mcp': return localize('chat.tool.mcp', 'MCP: {0} / {1}', source.serverId, source.remoteName);
				case 'dynamic': return localize('chat.tool.dynamic', 'Dynamic tool: {0}', source.name);
				case 'extension': return localize('chat.tool.extension', 'Extension: {0}', source.id);
				case 'system': return localize('chat.tool.system', 'System: {0}', source.id);
			}
		}) ?? [];
		if (invocation.groupLabel || call.binding?.activity) {
			sources.unshift(localize('chat.tool.name', 'Tool: {0}', call.name));
		}
		if (call.binding?.caller.type === 'codeMode') sources.push(localize('chat.tool.parent', 'Parent call: {0}', call.binding.caller.parentToolCallId));
		this.setText(this.source, sources.join(' · '));
		this.setText(this.activity, call.binding?.activity?.type === 'command' ? '' : getToolSpecificDataDescription(call.binding?.activity));
	}

	/** Only a trusted file activity, resolved inside the originating turn's directory, can open a file. */
	public setFileLink(invocation: IChatToolInvocation, directory: FileSearchDirectory | undefined, open: ((href: string) => void) | undefined): void {
		const activity = invocation.call.binding?.activity;
		const path = activity?.type === 'fileRead' || activity?.type === 'fileEdit' ? activity.path.replaceAll('\\', '/') : undefined;
		const root = directory?.resource;
		let resource: URI | undefined;
		if (root && open && invocation.result && !invocation.result.isError && path && !path.startsWith('//') && !/[\u0000-\u001f]/u.test(path)) {
			const candidate = /^(?:[a-z]:)?\//iu.test(path)
				? URI.joinPath(root.scheme === 'file' ? URI.file(path) : root.with({ path }), '.')
				: URI.joinPath(root, path);
			if (extUri.isEqualOrParent(candidate, root)) resource = candidate;
		}
		this.openLink = open;
		this.target.hidden = !!resource || !this.target.textContent;
		if (!resource) { this.fileLink.remove(); return; }
		if (!this.fileLink.parentNode) this.summary.append(this.fileLink);
		this.fileLink.setAttribute('href', resource.toString());
		this.fileLink.title = path!;
		this.setText(this.fileLink, basename(resource));
	}

	private setText(element: HTMLElement, text: string): void {
		if (element.textContent !== text) {
			element.textContent = text;
		}
		element.hidden = !text;
	}
}
