import { setChatDisclosureExpanded } from '../chatDisclosure.js';
import { ChatToolStreamingSubPart } from './chatToolStreamingSubPart.js';
import { ChatTerminalToolProgressPart } from './chatTerminalToolProgressPart.js';
import { ChatSimpleToolProgressPart } from './chatSimpleToolProgressPart.js';
import { TerminalToolAutoExpand } from './terminalToolAutoExpand.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { ChatConfiguration } from '../../../../common/constants.js';
import { chatToolResultPresentation, type IChatToolInvocation } from '../../../../common/chatService/chatService.js';
import { ChatGroundedSearchPart } from './chatGroundedSearchPart.js';
import { ChatMcpAppSubPart } from './chatMcpAppSubPart.js';
import type { IChatMcpAppDelegate } from './chatMcpAppModel.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { h } from '../../../../../../../base/browser/dom.js';
import { Emitter } from '../../../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import type { IChatListItem } from '../../../../common/model/chatViewModel.js';
import { ChatToolOutputSubPart } from './chatToolOutputPart.js';
import { ChatToolProgressSubPart, type ChatToolDisclosureState } from './chatToolProgressPart.js';
import { isImageGenerationToolInvocation } from './chatToolPartUtilities.js';
import type { IChatContentPart } from '../chatContentParts.js';
import { ChatSubagentContentPart } from '../chatSubagentContentPart.js';
import { equals } from '../../../../../../../base/common/objects.js';

/** A view of one backend call; it never starts a tool or infers success from a closed Turn. */
export class ChatToolInvocationPart extends Disposable implements IChatContentPart {
	public setFileLink(directory: IChatListItem['fileReferenceDirectory'], open: ((href: string) => void) | undefined): void {
		this.progress.setFileLink(this.invocation, directory, open);
	}

	public getFileTreeInfos() { return this.output?.getFileTreeInfos() ?? []; }
	public getLastFocusedFileTree() { return this.output?.getLastFocusedFileTree(); }
	public get disclosureState(): ChatToolDisclosureState {
		if (!this.invocation.groupLabel) return this.progress.disclosureState;
		if (!this.output) return { ...this.progress.disclosureState, sections: this.savedSections, scroll: this.savedScroll };
		const sections = [...this.details.querySelectorAll<HTMLDetailsElement>('details[data-tool-section]:not([hidden])')];
		const positions = this.output instanceof ChatTerminalToolProgressPart
			? this.output.scrollTargets.map((node): [number, number] => [node.scrollLeft, node.scrollTop]) : undefined;
		return {
			...this.progress.disclosureState,
			sections: sections.map(section => [section.dataset.toolSection!, section.open]),
			scroll: positions?.some(([left, top]) => left || top) ? positions : undefined,
		};
	}
	public restoreDisclosure(state: ChatToolDisclosureState): void {
		this.progress.restoreDisclosure(state);
		this.savedSections = state.sections;
		this.savedScroll = state.scroll;
		if (this.output) this.restoreSections();
		else if (state.open) this.renderDetails();
	}
	private restoreSections(): void {
		if (this.savedSections?.length) {
			const sections = new Map(this.savedSections);
			this.savedSections = undefined;
			for (const section of this.details.querySelectorAll<HTMLDetailsElement>('details[data-tool-section]')) {
				const open = sections.get(section.dataset.toolSection!);
				if (open !== undefined) setChatDisclosureExpanded(section, open);
			}
		}
		if (this.savedScroll && this.output instanceof ChatTerminalToolProgressPart) {
			const targets = this.output.scrollTargets;
			this.savedScroll.forEach(([left, top], i) => {
				if (left || top) targets[i].scrollTo(left, top);
			});
			this.savedScroll = undefined;
		}
	}
	/** Live output and manually opened details retain their interaction state outside the viewport. */
	public get keepMounted(): boolean {
		const { result, stopped, waitingFor } = this.invocation;
		return this.grounding.value?.keepMounted === true || !!waitingFor || (!result && !stopped) || this.app.value?.keepMounted === true || (this.details.open && this.progress.hasUserInteracted);
	}
	public readonly domNode: HTMLElement;
	public readonly toolCallId: string;
	private readonly details: HTMLDetailsElement;
	private readonly progress: ChatToolProgressSubPart;
	private output?: ChatToolOutputSubPart | ChatTerminalToolProgressPart;
	private savedSections?: ChatToolDisclosureState['sections'];
	private savedScroll?: readonly [number, number][];
	private readonly outputLifetime = this._register(new MutableDisposable<DisposableStore>());
	private readonly streaming: ChatToolStreamingSubPart;
	private readonly simple: ChatSimpleToolProgressPart;
	private readonly grounding = this._register(new MutableDisposable<ChatGroundedSearchPart>());
	private readonly groundingChanges = this._register(new MutableDisposable());
	private groundingIdentity: string | undefined;
	private readonly app = this._register(new MutableDisposable<ChatMcpAppSubPart>());
	private readonly subagent = this._register(new MutableDisposable<ChatSubagentContentPart>());
	private subagentIdentity: string | undefined;
	private readonly appChanges = this._register(new MutableDisposable());
	private visible = true;
	private autoExpanded = false;
	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	public readonly onDidChangeHeight = this._onDidChangeHeight.event;

	constructor(
		document: Document,
		private invocation: IChatToolInvocation,
		private source: IChatListItem['attachmentSource'],
		private readonly appDelegate: IChatMcpAppDelegate | undefined,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		this.toolCallId = invocation.call.toolCallId;
		this.domNode = h(document, 'div');
		this.domNode.dataset.toolCallId = this.toolCallId;
		this.progress = this._register(new ChatToolProgressSubPart(document, !!invocation.groupLabel));
		this.details = this.progress.domNode;
		this._register(this.progress.onDidChangeHeight(() => {
			if (this.details.open && !this.output) this.renderDetails();
			else if (!this.details.open && this.output) this.deferCommandOutput();
			this.app.value?.setVisible(this.visible && this.details.open);
			this._onDidChangeHeight.fire();
		}));
		this.streaming = this._register(new ChatToolStreamingSubPart(document));
		this.simple = this._register(new ChatSimpleToolProgressPart(document));
		this.details.append(this.streaming.domNode, this.simple.domNode);
		if (this.progress.technical) this.details.append(this.progress.technical);
		this.domNode.append(this.details);
		this._register(toDisposable(() => this.domNode.remove()));
		this.render(invocation, source);
	}

	private installOutput(invocation: IChatToolInvocation): ChatToolOutputSubPart | ChatTerminalToolProgressPart {
		this.details.removeAttribute('data-output-released');
		const lifetime = new DisposableStore();
		this.outputLifetime.value = lifetime;
		this.output = lifetime.add(invocation.call.binding?.activity?.type === 'command'
			? this.instantiation.createInstance(ChatTerminalToolProgressPart, this.domNode.ownerDocument, this.progress.summary, this.progress.technical)
			: this.instantiation.createInstance(ChatToolOutputSubPart, this.domNode.ownerDocument));
		lifetime.add(this.output.onDidChangeHeight(() => this._onDidChangeHeight.fire()));
		if (this.output instanceof ChatTerminalToolProgressPart) {
			const terminal = this.output;
			const autoExpand = lifetime.add(new TerminalToolAutoExpand({
				onCommandExecuted: terminal.onCommandExecuted,
				onCommandFinished: terminal.onCommandFinished,
				onWillData: terminal.onWillData,
				shouldAutoExpand: () => this.visible && !this.details.open && !this.progress.hasUserInteracted,
				hasRealOutput: () => terminal.hasRealOutput,
			}));
			lifetime.add(autoExpand.onDidRequestExpand(() => { this.autoExpanded = true; this.progress.setExpanded(true); }));
		}
		this.output.setVisible(this.visible);
		this.details.insertBefore(this.output.domNode, this.simple.domNode);
		return this.output;
	}

	/** Updates text in place so a streaming result retains its disclosure and keyboard focus. */
	public render(invocation: IChatToolInvocation, source?: IChatListItem['attachmentSource']): void {
		this.invocation = invocation;
		this.source = source;
		this.progress.render(invocation);
		if (!this.details.open && this.deferCommandOutput()) return;
		this.renderDetails();
	}

	/** A closed text command only needs its reading position, not its output DOM and listeners. */
	private deferCommandOutput(): boolean {
		const { call, groupLabel, result } = this.invocation;
		if (!groupLabel || call.binding?.activity?.type !== 'command' || !result || result.isError) return false;
		if (!this.output) return true;
		// The result pager owns its current page and any pending read.
		if (!(this.output instanceof ChatTerminalToolProgressPart) || result.outputPreview) return false;
		const state = this.disclosureState;
		this.savedSections = state.sections;
		this.savedScroll = state.scroll;
		this.outputLifetime.clear();
		this.output = undefined;
		this.details.toggleAttribute('data-output-released', true);
		return true;
	}

	private renderDetails(): void {
		const { invocation, source } = this;
		const { call, result } = invocation;
		this.renderSubagent(invocation, source);
		this.renderGrounding(invocation, source);
		const imageGeneration = isImageGenerationToolInvocation(invocation);
		const content = result?.content ?? [];
		const command = invocation.call.binding?.activity?.type === 'command';
		const active = this.domNode.ownerDocument.activeElement as HTMLElement | null;
		const focusedOutput = active && this.output?.domNode.contains(active) ? active : undefined;
		const output = !this.output || command !== (this.output instanceof ChatTerminalToolProgressPart)
			? this.installOutput(invocation) : this.output;
		this.streaming.render(invocation);
		output.render(invocation, source, {
			generatedImages: imageGeneration && !!result && !result.isError && content.some(part => part.type === 'imageUrl' || part.type === 'imageAttachment'),
		});
		output.domNode.hidden = this.simple.render(invocation) && !result?.outputPreview;
		this.restoreSections();
		if (focusedOutput && !focusedOutput.isConnected && this.domNode.ownerDocument.activeElement === this.domNode.ownerDocument.body) {
			output.domNode.querySelector<HTMLElement>('[data-tool-section="input"] pre')?.focus({ preventScroll: true });
		}
		if (output instanceof ChatTerminalToolProgressPart && !this.progress.hasUserInteracted) {
			if (result?.isError && this.configuration.getValue<boolean>(ChatConfiguration.AutoExpandToolFailures) !== false) {
				this.autoExpanded = true;
				this.progress.setExpanded(true);
			} else if (result && !result.isError && this.autoExpanded) {
				this.progress.setExpanded(false);
				this.autoExpanded = false;
			}
		}
		const appIndex = content.findIndex(part => part.type === 'artifact' && part.artifact.source.type === 'mcpApp');
		const artifact = content[appIndex];
		if (source && result && artifact?.type === 'artifact' && artifact.artifact.source.type === 'mcpApp') {
			const coordinate = { sessionId: source.sessionId, threadId: source.threadId, itemId: result.itemId, contentIndex: appIndex };
			const identity = JSON.stringify([coordinate, artifact.artifact.source, artifact.artifact.contentDigest]);
			if (this.app.value?.identity !== identity) {
				const app = this.instantiation.createInstance(ChatMcpAppSubPart, this.domNode.ownerDocument, coordinate, artifact.artifact, call.argumentsJson, result, this.appDelegate);
				this.app.value = app;
				this.appChanges.value = app.onDidChangeHeight(() => this._onDidChangeHeight.fire());
				this.details.append(app.domNode);
				app.setVisible(this.visible && this.details.open);
			} else {
				this.app.value.update(call.argumentsJson, result);
			}
		} else {
			this.appChanges.clear();
			this.app.clear();
		}
	}

	private renderGrounding({ call, result }: IChatToolInvocation, source: IChatListItem['attachmentSource']): void {
		const receipt = call.name === 'web_search' && result && !result.isError && result.content?.some(part =>
			part.type === 'artifact' && part.artifact.source.type === 'viewMetadata' && part.artifact.mimeType === 'application/vnd.ash.google-search');
		const identity = receipt && source ? JSON.stringify([source, call.turnId, call.toolCallId]) : undefined;
		if (identity === this.groundingIdentity) return;
		this.groundingIdentity = identity;
		this.groundingChanges.clear();
		this.grounding.clear();
		if (identity && source) {
			const part = this.grounding.value = this.instantiation.createInstance(ChatGroundedSearchPart, this.domNode.ownerDocument, {
				sessionId: source.sessionId, threadId: source.threadId, turnId: call.turnId, toolCallId: call.toolCallId,
			});
			this.groundingChanges.value = part.onDidChangeHeight(() => this._onDidChangeHeight.fire());
			this.domNode.append(part.domNode);
		}
	}

	private renderSubagent(invocation: IChatToolInvocation, source: IChatListItem['attachmentSource']): void {
		const activity = invocation.subagentActivity;
		const target = activity && chatToolResultPresentation(invocation.result);
		const identity = target?.type === 'sessionTarget' && source ? JSON.stringify([source.sessionId, target]) : undefined;
		const replaced = identity !== this.subagentIdentity;
		if (replaced) {
			this.subagentIdentity = identity;
			this.subagent.clear();
			if (identity && target?.type === 'sessionTarget' && source) {
				const part = this.subagent.value = this.instantiation.createInstance(ChatSubagentContentPart, this.domNode.ownerDocument, target, source.sessionId);
				part.setVisible(this.visible);
				this.domNode.prepend(part.domNode);
			}
		}
		const changed = activity && this.subagent.value?.render(activity);
		if (replaced || changed) this._onDidChangeHeight.fire();
	}

	public get codeblocks() {
		return this.output?.codeblocks.map(info => ({
			...info, focus: () => {
				if (this.isDisposed || !this.visible) return;
				this.progress.setExpanded(true);
				info.focus();
			}
		})) ?? [];
	}

	public hasSameContent(other: IChatListItem): boolean {
		const next = other.toolInvocation;
		const current = this.invocation;
		if (current === next) { return true; }
		return !!next && current.call === next.call && current.result === next.result && current.stopped === next.stopped
			&& current.waitingFor === next.waitingFor && current.executionStarted === next.executionStarted && current.streaming === next.streaming
			&& equals(current.subagentActivity, next.subagentActivity)
			&& current.output.length === next.output.length && current.output.every((output, index) => output === next.output[index]);
	}

	public setVisible(visible: boolean): void {
		this.visible = visible;
		this.app.value?.setVisible(visible && this.details.open);
		this.subagent.value?.setVisible(visible);
		this.output?.setVisible(visible);
	}
}
