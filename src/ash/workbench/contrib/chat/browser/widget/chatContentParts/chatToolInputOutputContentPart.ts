import { bindChatDisclosure, setChatDisclosureExpanded } from './chatDisclosure.js';
import type { IChatToolInvocation } from '../../../common/chatService/chatService.js';
import type { IChatListItem } from '../../../common/model/chatViewModel.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import type { ToolResultTextPage, ToolResultTextSource } from '../../../../../../platform/agentHost/common/agent.js';
import { IAgentThreadService } from '../../../../../../platform/agentHost/common/agentService.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { defaultButtonStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { h } from '../../../../../../base/browser/dom.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { isArtifactTool } from './chatToolGroupSummary.js';
import { bindChatSourceLinks, createChatLinkPreview, createChatLinkPreviewRow } from './chatRichLink.js';
import './media/chatCollapsibleContentPart.css';

function requestFields(document: Document, text: string, invocation: IChatToolInvocation): HTMLElement | undefined {
	if (text.length > 65536 || !text.startsWith('{')) return undefined;
	try {
		const value: unknown = JSON.parse(text);
		if (!value || typeof value !== 'object') return undefined;
		const entries = Object.entries(value);
		if (isArtifactTool(invocation)) {
			const { name } = invocation.call;
			const action = name === 'create_artifact' ? 'create' : name === 'draft_design_system' ? 'propose'
				: ['search_artifact_assets', 'list_design_systems', 'read_bound_artifact', 'read_bound_data'].includes(name) ? 'read' : 'edit';
			entries.unshift([localize('chat.tool.action', 'Action'), action]);
		}
		if (!entries.length || entries.length > 32) return undefined;
		const fields = h(document, 'dl', { className: 'ash-chat-tool-fields ash-chat-disclosure-scroll' });
		for (const [key, field] of entries) {
			const data = typeof field === 'string' ? field : JSON.stringify(field, null, 2);
			fields.append(h(document, 'dt', {}, key), h(document, 'dd', {}, h(document, 'pre', {}, data)));
		}
		return fields;
	} catch {
		return undefined;
	}
}

/** Only the built-in source-producing tool can turn its JSON into links. */
function webSearchResults(document: Document, text: string): HTMLElement | undefined {
	if (text.length > 65536 || !text.startsWith('{')) return undefined;
	let results: unknown;
	try { results = JSON.parse(text)?.results; } catch { return undefined; }
	if (!Array.isArray(results) || !results.length || results.length > 64) return undefined;
	const links = new Map<string, HTMLAnchorElement>();
	for (const result of results) {
		const url = typeof result?.url === 'string' && URL.parse(result.url);
		if (!url || !['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password || links.has(url.href)) continue;
		const row = createChatLinkPreviewRow(document, url.href, typeof result.title === 'string' ? result.title : '');
		row.rel = 'noopener noreferrer';
		links.set(url.href, row);
	}
	if (!links.size) return undefined;
	const preview = createChatLinkPreview(document, [...links.values()]);
	preview.classList.add('ash-chat-tool-result', 'ash-chat-disclosure-scroll');
	return preview;
}

/** Keep the exact payload available alongside a readable, inert summary. */
function responseSummary(text: string, invocation: IChatToolInvocation): string | undefined {
	if (text.length > 65536 || !text.startsWith('{')) return undefined;
	try {
		const result = JSON.parse(text);
		if (!result || typeof result !== 'object' || Array.isArray(result)) return undefined;
		if (isArtifactTool(invocation) && typeof result.kind === 'string' && typeof result.title === 'string' && (result.saved === true || typeof result.content === 'string')) {
			if (result.saved === true) return localize('chat.tool.savedTitle', 'Saved “{0}”.', result.title);
			return [localize('chat.tool.readTitle', 'Read “{0}”.', result.title), result.content].filter(Boolean).join('\n\n');
		}
		for (const key of ['message', 'summary', 'text', 'output']) {
			if (typeof result[key] === 'string' && result[key].trim()) return result[key];
		}
		return JSON.stringify(result, null, 2);
	} catch { return undefined; }
}

interface ToolTextSection {
	readonly details: HTMLDetailsElement;
	original?: DisposableStore;
	readonly summary: HTMLElement;
	readonly content: HTMLElement;
	readonly text: Text;
}

const outputSections = ['stdout', 'stderr', 'result'] as const;

export interface IToolOutputPresentation {
	readonly stdout: string;
	readonly stderr: string;
	readonly result: string;
}

/** Projects tool evidence into independently scrollable disclosures with access to the original. */
export class ChatCollapsibleInputOutputContentPart extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly sections = new Map<'input' | 'stdout' | 'stderr' | 'result', ToolTextSection>();
	private readonly pager = this._register(new MutableDisposable<ToolResultPager>());
	private previewText = '';
	private requestText: string | undefined;
	private responseText: string | undefined;
	private readonly changedHeight = this._register(new Emitter<void>());
	public readonly onDidChangeHeight = this.changedHeight.event;

	constructor(document: Document,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IOpenerService private readonly opener: IOpenerService,
	) {
		super();
		this.domNode = h(document, 'div');
		this.domNode.className = 'ash-chat-tool-io';
		for (const key of ['input', ...outputSections] as const) {
			const details = h(document, 'details');
			details.className = 'ash-chat-tool-io-section';
			details.dataset.toolSection = key;
			details.hidden = true;
			const summary = h(document, 'summary');
			const content = h(document, 'pre');
			content.tabIndex = 0;
			content.setAttribute('role', 'region');
			const text = document.createTextNode('');
			content.append(text);
			details.append(summary, '\n', content);
			this.domNode.append(details);
			this.sections.set(key, { details, summary, content, text });
			bindChatDisclosure(this._store, details, () => this.changedHeight.fire());
		}
		this._register(toDisposable(() => this.domNode.remove()));
	}

	public getSection(key: 'input' | typeof outputSections[number]): ToolTextSection {
		return this.sections.get(key)!;
	}

	/** Reads the same literal output as the disclosures, including the current page of a large result. */
	public getOutputText(): string {
		const blocks: string[] = [];
		for (const key of outputSections) {
			const { summary, text } = this.sections.get(key)!;
			if (text.length) blocks.push(`${summary.textContent}\n${text.data}`);
		}
		return blocks.join('\n\n');
	}

	public render(invocation: IChatToolInvocation, presentation?: IToolOutputPresentation, source?: IChatListItem['attachmentSource']): void {
		const result = invocation.result;
		const textParts = result?.content?.flatMap(part => part.type === 'text' ? [part.text] : []);
		if (result?.outputPreview) {
			// Empty placeholders keep the original content indexes for attachment reads.
			while (textParts?.length && textParts.at(-1) === '') textParts.pop();
		}
		const resultText = textParts?.length ? textParts.join('\n') : result?.text ?? '';
		this.previewText = presentation?.result ?? resultText;
		if (source && result?.outputPreview) {
			const coordinate = { sessionId: source.sessionId, threadId: source.threadId, turnId: result.turnId, itemId: result.itemId, itemOrdinal: result.outputPreview.itemOrdinal };
			const identity = JSON.stringify(coordinate);
			if (this.pager.value?.identity !== identity) {
				const section = this.sections.get('result')!;
				const pager = this.instantiation.createInstance(ToolResultPager, section.details.ownerDocument, identity,
					coordinate, (text?: string) => {
						section.text.data = text ?? this.previewText;
						section.content.scrollTop = 0;
						section.content.scrollLeft = 0;
						this.changedHeight.fire();
					});
				this.pager.value = pager;
				section.details.insertBefore(pager.domNode, section.content);
			}
		} else {
			this.pager.clear();
		}
		const values = {
			input: { label: invocation.groupLabel ? localize('chat.tool.request', 'Request') : localize('chat.tool.input', 'Input'), text: invocation.call.argumentsJson },
			stdout: { label: localize('chat.tool.stdout', 'Standard output'), text: presentation?.stdout ?? invocation.output.filter(part => part.stream === 'stdout').map(part => part.text).join('\n') },
			stderr: { label: localize('chat.tool.stderr', 'Standard error'), text: presentation?.stderr ?? invocation.output.filter(part => part.stream === 'stderr').map(part => part.text).join('\n') },
			result: { label: result?.isError ? localize('chat.tool.error', 'Error') : invocation.groupLabel ? localize('chat.tool.response', 'Response') : localize('chat.tool.result', 'Result'), text: this.pager.value?.text ?? this.previewText },
		};
		let changed = false;
		for (const [key, section] of this.sections) {
			const value = values[key];
			section.content.classList.toggle('ash-chat-disclosure-scroll', !!invocation.groupLabel);
			// The command line already presents the input. Keep its original request in technical details.
			const commandInput = key === 'input' && invocation.call.binding?.activity?.type === 'command';
			const search = key === 'result' && invocation.call.name === 'web_search'
				&& invocation.call.binding?.sourceChain.some(source => source.type === 'extension' && source.id === 'web_search');
			const formatted = (invocation.groupLabel || search) && !commandInput;
			if (formatted && section.details.hidden && value.text && !search) setChatDisclosureExpanded(section.details, true);
			if (formatted && !invocation.streaming && (key === 'input' || key === 'result')) {
				const input = key === 'input';
				const text = !input && (this.pager.value || result?.isError || result?.outputPreview) ? '' : value.text;
				if ((input ? this.requestText : this.responseText) !== text) {
					if (input) this.requestText = text;
					else this.responseText = text;
					const document = section.details.ownerDocument;
					const sources = search ? webSearchResults(document, text) : undefined;
					const readable = input ? requestFields(document, text, invocation) : sources ?? (invocation.groupLabel && responseSummary(text, invocation));
					const previous = section.content.closest<HTMLDetailsElement>('details.ash-chat-tool-raw');
					if (previous) previous.replaceWith(section.content);
					section.details.querySelector('.ash-chat-tool-fields, .ash-chat-tool-result')?.remove();
					section.original?.clear();
					if (readable) {
						const summary = h(document, 'summary', {}, localize('chat.tool.raw', 'View original'));
						const raw = h(document, 'details', { className: 'ash-chat-tool-raw' }, summary);
						section.original ??= this._register(new DisposableStore());
						if (sources) {
							if (section.details.hidden) setChatDisclosureExpanded(section.details, true);
							section.original.add(bindChatSourceLinks(sources, href => {
								void this.opener.open(href, { openExternal: true, fromUserGesture: true, allowCommands: false, allowContributedOpeners: false });
							}));
						}
						bindChatDisclosure(section.original, raw, () => this.changedHeight.fire(), previous?.open);
						section.details.append(typeof readable === 'string' ? h(document, 'pre', { className: 'ash-chat-tool-result ash-chat-disclosure-scroll' }, readable) : readable, raw);
						raw.append(section.content);
					}
					changed = true;
				}
			}
			if (section.summary.textContent !== value.label) {
				section.summary.textContent = value.label;
				section.content.setAttribute('aria-label', value.label);
				changed = true;
			}
			section.details.classList.toggle('error', key === 'stderr' || key === 'result' && result?.isError === true);
			section.details.hidden = !value.text && !(key === 'result' && this.pager.value);
			if (section.text.data === value.text) {
				continue;
			}
			// Append to the existing text node so selecting earlier output survives streaming.
			if (value.text.startsWith(section.text.data)) {
				section.text.appendData(value.text.slice(section.text.length));
			} else {
				section.text.data = value.text;
			}
			changed = true;
		}
		if (changed) {
			this.changedHeight.fire();
		}
	}
}

/** Keeps one literal page in the row. Retiring the row also retires its pending read. */
class ToolResultPager extends Disposable {
	readonly domNode: HTMLElement;
	private readonly status: HTMLElement;
	private readonly previous: Button;
	private readonly next: Button;
	private readonly abort = new AbortController();
	private readonly offsets: number[] = [];
	private page: ToolResultTextPage | undefined;
	private pending = false;

	get text(): string | undefined { return this.page?.text; }

	constructor(
		document: Document,
		readonly identity: string,
		private readonly source: ToolResultTextSource,
		private readonly updateText: (text?: string) => void,
		@IAgentThreadService private readonly threadService: IAgentThreadService,
	) {
		super();
		this.domNode = h(document, 'div');
		this.domNode.className = 'ash-chat-tool-result-pager';
		this.status = h(document, 'span');
		this.status.setAttribute('role', 'status');
		this.domNode.append(this.status);
		const buttonOptions = { ...defaultButtonStyles, size: 'small', presentation: 'quiet', label: '' } as const;
		this.previous = this._register(new Button(this.domNode, { ...buttonOptions, onClick: () => this.back() }));
		this.next = this._register(new Button(this.domNode, {
			...buttonOptions,
			onClick: () => {
				const offset = this.page ? this.page.nextOffset : 0;
				if (offset !== undefined) void this.load(offset, this.offsets.length);
			},
		}));
		this._register(toDisposable(() => {
			this.abort.abort();
			this.domNode.remove();
		}));
		this.renderControls();
	}

	private back(): void {
		if (this.pending || !this.page) return;
		const previousIndex = this.offsets.length - 2;
		if (previousIndex >= 0) {
			void this.load(this.offsets[previousIndex], previousIndex);
			return;
		}
		this.page = undefined;
		this.offsets.length = 0;
		this.next.element.focus();
		this.renderControls();
		this.updateText();
	}

	private async load(offset: number, index: number): Promise<void> {
		if (this.pending) return;
		this.pending = true;
		this.renderControls(localize('chat.tool.outputLoading', 'Loading output…'));
		let status: string | undefined;
		try {
			const page = await this.threadService.readToolResultText(this.source, offset, this.abort.signal);
			if (this.abort.signal.aborted) return;
			this.page = page;
			this.offsets.splice(index, this.offsets.length - index, offset);
			this.updateText(page.text);
		} catch {
			status = localize('chat.tool.outputReadFailed', 'Could not read output. Try again.');
		} finally {
			this.pending = false;
			if (!this.abort.signal.aborted) this.renderControls(status);
		}
	}

	private renderControls(status?: string): void {
		this.status.textContent = status ?? (this.page
			? localize('chat.tool.outputPage', 'Output page {0}', this.offsets.length)
			: localize('chat.tool.outputPreview', 'Output preview'));
		this.previous.element.hidden = !this.page;
		this.previous.label = this.offsets.length > 1
			? localize('chat.tool.outputPreviousPage', 'Previous page')
			: localize('chat.tool.outputBackToPreview', 'Back to preview');
		this.previous.element.setAttribute('aria-disabled', String(this.pending));
		this.next.label = this.page
			? localize('chat.tool.outputNextPage', 'Next page')
			: localize('chat.tool.outputRead', 'Read full output');
		this.next.element.setAttribute('aria-disabled', String(this.pending || !!this.page && this.page.nextOffset === undefined));
	}
}
