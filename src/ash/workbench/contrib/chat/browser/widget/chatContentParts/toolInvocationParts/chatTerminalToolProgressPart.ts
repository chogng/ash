import { addDisposableListener, h } from '../../../../../../../base/browser/dom.js';
import { restoreFocus } from '../../../../../../../base/browser/focus.js';
import { status } from '../../../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../../../base/browser/ui/button/button.js';
import { Lxicon } from '../../../../../../../base/common/lxicons.js';
import { AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../../../../platform/accessibility/browser/accessibleView.js';
import { IClipboardService } from '../../../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../../../platform/contextkey/browser/contextKeyService.js';
import type { IAgentCommandTerminalTarget } from '../../../../../../../platform/terminal/common/terminal.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../../../../platform/theme/browser/defaultStyles.js';
import { localize } from '../../../../../../../nls.js';
import type { IChatToolInvocation } from '../../../../common/chatService/chatService.js';
import type { IChatListItem } from '../../../../common/model/chatViewModel.js';
import { BaseChatToolInvocationSubPart } from './chatToolInvocationSubPart.js';
import { ChatToolOutputSubPart } from './chatToolOutputPart.js';
import { CopyActionViewItem, type CopyActionOperation } from '../../copyActionViewItem.js';
import type { IToolOutputPresentation } from '../chatToolInputOutputContentPart.js';
import { Emitter } from '../../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { ChatContextKeys } from '../../../../common/actions/chatContextKeys.js';
import { TerminalChatCommandId } from '../../../../../terminal/terminalContribChatExports.js';
import '../media/chatTerminalToolProgressPart.css';

/** Command coordinates come from the frozen binding; command output remains literal evidence. */
export class ChatTerminalToolProgressPart extends BaseChatToolInvocationSubPart {
	private static readonly outputOwners = new WeakMap<Element, ChatTerminalToolProgressPart>();

	public static getFocusedProgressPart(target: Element): ChatTerminalToolProgressPart | undefined {
		return target.isConnected ? this.outputOwners.get(target) : undefined;
	}

	private readonly executed = this._register(new Emitter<void>());
	public readonly onCommandExecuted = this.executed.event;
	private readonly finished = this._register(new Emitter<void>());
	public readonly onCommandFinished = this.finished.event;
	private readonly data = this._register(new Emitter<void>());
	public readonly onWillData = this.data.event;
	private active = false;
	private lastOutput: IChatToolInvocation['output'] = [];
	public hasRealOutput = false;
	private readonly command: HTMLElement;
	private readonly directory?: HTMLElement;
	private directoryText = '';
	private readonly copy?: Button;
	private readonly commandStatus?: HTMLElement;
	private readonly terminalActions: HTMLElement;
	private terminalTarget: IAgentCommandTerminalTarget | undefined;
	private readonly output: ChatToolOutputSubPart;

	constructor(document: Document,
		private readonly invocationSummary: HTMLElement,
		technical: HTMLDetailsElement | undefined,
		@IInstantiationService instantiation: IInstantiationService,
		@IClipboardService clipboard: IClipboardService,
		@INotificationService notifications: INotificationService,
		@ICommandService commands: ICommandService,
		@IContextKeyService contexts: IContextKeyService,
		@IAccessibleViewService accessibleViews: IAccessibleViewService,
	) {
		super(h(document, 'div'));
		this.domNode.className = 'ash-chat-tool-io';
		this.command = h(document, 'pre');
		this.command.tabIndex = 0;
		this.command.setAttribute('aria-label', localize('chat.approval.command', 'Command and arguments'));
		this.output = this._register(instantiation.createInstance(ChatToolOutputSubPart, document));
		this._register(this.output.onDidChangeHeight(() => this.changedHeight.fire()));
		const copyCommand = {
			run: () => clipboard.writeText(this.command.textContent ?? ''),
			onSuccess: () => { if (!this.isDisposed) status(localize('chat.tool.commandCopied', 'Command and arguments copied.')); },
			onError: (error: unknown) => { if (!this.isDisposed) notifications.error(localize('chat.tool.commandCopyFailed', 'Could not copy the command: {0}', String(error))); },
		};
		if (technical) {
			this.command.classList.add('ash-chat-disclosure-scroll');
			const line = h(document, 'div', { className: 'ash-chat-tool-command-line' }, this.command);
			this.domNode.append(line);
			this.renderCopy(line, 'chat.tool.copyCommandLine', localize('chat.tool.copyCommandLine', 'Copy command'), copyCommand);
			const input = this.output.inputOutput.getSection('input').details;
			technical.append(input);
			this._register(toDisposable(() => input.remove()));
			this.commandStatus = h(document, 'p', { className: 'ash-chat-tool-command-status' });
		} else {
			this.directory = h(document, 'p');
			this.domNode.append(this.command, this.directory);
			this.copy = this._register(new Button(this.domNode, {
				...defaultButtonStyles, label: localize('chat.tool.copyCommand', 'Copy command and arguments'), presentation: 'secondary',
				onClick: () => { void copyCommand.run().then(copyCommand.onSuccess, copyCommand.onError); },
			}));
			this.copy.element.classList.add('ash-chat-tool-copy-command');
		}
		this.terminalActions = h(document, 'div');
		this.terminalActions.className = 'ash-chat-tool-terminal-actions';
		this.terminalActions.hidden = true;
		for (const [label, takeInput] of [
			[localize('chat.tool.openAgentTerminal', 'Show Terminal'), false],
			[localize('chat.tool.takeAgentTerminalInput', 'Take Over Terminal Input'), true],
		] as const) {
			this._register(new Button(this.terminalActions, {
				...defaultButtonStyles, label, presentation: 'secondary',
				onClick: () => {
					const target = this.terminalTarget;
					if (target) void commands.executeCommand(TerminalChatCommandId.RevealAgentCommand, target, takeInput).then(() => {
						if (takeInput && !this.isDisposed) status(localize('chat.tool.agentTerminalInputTaken', 'You now control the Agent terminal input.'));
					}).catch(() => {
						if (!this.isDisposed) notifications.error(localize('chat.tool.agentTerminalUnavailable', 'Could not connect to the Agent terminal. It may have ended or be controlled by another window.'));
					});
				},
			}));
		}
		this.domNode.append(this.terminalActions, this.output.domNode);
		if (this.commandStatus) this.domNode.append(this.commandStatus);
		for (const [key, label] of [
			['stdout', localize('chat.tool.copyStdout', 'Copy standard output')],
			['stderr', localize('chat.tool.copyStderr', 'Copy standard error')],
			['result', localize('chat.tool.copyResult', 'Copy result')],
		] as const) {
			const { summary, content: region } = this.output.inputOutput.getSection(key);
			if (technical) {
				const host = h(document, 'span', { className: 'ash-chat-tool-copy-output' });
				summary.after(host);
				this.renderCopy(host, `chat.tool.copy.${key}`, label, {
					run: () => clipboard.writeText(region.textContent ?? ''),
					onSuccess: () => status(localize('chat.tool.outputCopied', 'Output copied.')),
					onError: error => notifications.error(localize('chat.tool.outputCopyFailed', 'Could not copy the output: {0}', String(error))),
				});
			}
			this._register(addDisposableListener(region, 'focus', () => {
				// Rows are built off DOM. Bind the context once the region has a live Chat ancestor.
				if (!ChatTerminalToolProgressPart.outputOwners.has(region)) {
					const scope = this._register(contexts.createScoped(region));
					ChatContextKeys.inChatTerminalToolOutput.bindTo(scope).set(true);
					ChatTerminalToolProgressPart.outputOwners.set(region, this);
					this._register(toDisposable(() => ChatTerminalToolProgressPart.outputOwners.delete(region)));
				}
				const hint = accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.TerminalChatOutput);
				if (hint) region.setAttribute('aria-description', hint);
				else region.removeAttribute('aria-description');
			}));
		}
	}

	private renderCopy(container: HTMLElement, id: string, label: string, operation: CopyActionOperation): void {
		const action = { id, label, tooltip: localize('chat.message.copyTooltip', 'Copy'), icon: Lxicon.copy, enabled: true, run: operation.run };
		this._register(new CopyActionViewItem(action, { iconOnly: true, buttonStyles: defaultButtonStyles }, () => operation, 'small')).render(container);
	}

	public render(invocation: IChatToolInvocation, source: IChatListItem['attachmentSource'], options: { readonly generatedImages: boolean; }): void {
		const session = getShellTerminalSession(invocation);
		const presentation = session?.output ?? getShellCommandOutput(invocation);
		this.terminalTarget = !invocation.stopped && session && invocation.commandTerminalSource
			? { ...invocation.commandTerminalSource, toolCallId: invocation.call.toolCallId, commandSessionId: session.id }
			: undefined;
		this.terminalActions.hidden = !this.terminalTarget;
		const running = !invocation.result && !invocation.stopped && !invocation.waitingFor
			&& (invocation.executionStarted === true || invocation.output.length > 0);
		if (running && !this.active) { this.executed.fire(); }
		const changed = this.lastOutput !== invocation.output;
		this.lastOutput = invocation.output;
		this.hasRealOutput = presentation
			? !!(presentation.stdout.trim() || presentation.stderr.trim())
			: this.lastOutput.some(part => part.text.trim().length > 0);
		if (running && changed && this.hasRealOutput) { this.data.fire(); }
		if (!running && this.active) { this.finished.fire(); }
		this.active = running;
		const activity = invocation.call.binding?.activity;
		const command = activity?.type === 'command' ? activity : undefined;
		const commandText = command ? invocation.groupLabel?.target ?? `${command.program} ${JSON.stringify(command.arguments)}` : '';
		const directoryText = command ? localize('chat.tool.workingDirectory', 'Working directory: {0}', command.workingDirectory) : '';
		const commandChanged = this.command.textContent !== commandText || this.directoryText !== directoryText;
		if (this.command.textContent !== commandText) this.command.textContent = commandText;
		this.command.hidden = !command;
		this.directoryText = directoryText;
		if (this.directory) {
			if (this.directory.textContent !== directoryText) this.directory.textContent = directoryText;
			this.directory.hidden = !command;
		}
		if (this.copy) this.copy.enabled = command !== undefined;
		// Keep exit and truncation notices separate from the copyable output streams.
		const statusText = presentation?.result ?? '';
		const statusChanged = this.commandStatus && this.commandStatus.textContent !== statusText;
		if (statusChanged) this.commandStatus.textContent = statusText;
		this.output.render(invocation, source, options, this.commandStatus && presentation ? { ...presentation, result: '' } : presentation);
		if (commandChanged || statusChanged) this.changedHeight.fire();
	}

	public getCommandAndOutputAsText(): string {
		const command = [this.command.textContent, this.directoryText].filter(Boolean).join('\n');
		return [command, this.output.inputOutput.getOutputText(), this.commandStatus?.textContent].filter(Boolean).join('\n\n');
	}

	public get scrollTargets(): readonly HTMLElement[] {
		const sections = ['input', 'stdout', 'stderr', 'result'] as const;
		return [this.command, ...sections.map(key => this.output.inputOutput.getSection(key).content)];
	}

	public focusOutput(origin: HTMLElement): void {
		if (!restoreFocus(origin)) restoreFocus(this.invocationSummary);
	}

	public getFileTreeInfos() { return this.output.getFileTreeInfos(); }
	public getLastFocusedFileTree() { return this.output.getLastFocusedFileTree(); }

	public get codeblocks() { return this.output.codeblocks; }

	public setVisible(visible: boolean): void {
		this.output.setVisible(visible);
	}
}

function getShellTerminalSession(invocation: IChatToolInvocation): { id: string; output: IToolOutputPresentation; } | undefined {
	const { call, result } = invocation;
	if (call.name !== 'shell-session' || !result || result.isError || !isLocalCommand(call)) return undefined;
	try {
		const session = JSON.parse(result.text);
		if (session?.terminal !== true || session.status !== 'running' || typeof session.session_id !== 'string' || !/^cmd-[a-f0-9]{32}$/i.test(session.session_id)
			|| typeof session.stdout?.text !== 'string' || typeof session.stderr?.text !== 'string') return undefined;
		return {
			id: session.session_id,
			output: { stdout: session.stdout.text, stderr: session.stderr.text, result: localize('chat.tool.agentTerminalStarted', 'Terminal session started.') },
		};
	} catch {
		return undefined;
	}
}

function isLocalCommand(call: IChatToolInvocation['call']): boolean {
	return call.binding?.sourceChain.some(source => source.type === 'product' && source.component === 'ash-app-server') ?? false;
}

/** Built-in shell results carry process output in the model-facing JSON envelope. */
function getShellCommandOutput(invocation: IChatToolInvocation): IToolOutputPresentation | undefined {
	const { call, result, output } = invocation;
	if (call.name !== 'shell-command' || result?.outputPreview || result?.isError || !isLocalCommand(call)) return undefined;
	const content = result?.content;
	if (content?.length && (content.length !== 1 || content[0].type !== 'text')) return undefined;
	const text = content?.[0]?.type === 'text' ? content[0].text : result?.text
		?? (output.length === 1 && output[0].stream === 'stdout' ? output[0].text : undefined);
	if (!text?.startsWith('{')) return undefined;
	try {
		const envelope = JSON.parse(text);
		const command = envelope?.tool === 'shell-command' ? envelope.result : undefined;
		if (!command || typeof command.stdout !== 'string' || typeof command.stderr !== 'string'
			|| typeof command.stdout_truncated !== 'boolean' || typeof command.stderr_truncated !== 'boolean'
			|| (command.exit_code !== null && !Number.isInteger(command.exit_code))) return undefined;
		const status = command.exit_code === null
			? localize('chat.tool.commandNoExitCode', 'Process ended without an exit code.')
			: localize('chat.tool.commandExitCode', 'Exit code: {0}', command.exit_code);
		const details = [status];
		if (!command.stdout && !command.stderr) details.push(localize('chat.tool.commandNoOutput', 'No output.'));
		if (command.stdout_truncated) details.push(localize('chat.tool.commandStdoutTruncated', 'Standard output was truncated.'));
		if (command.stderr_truncated) details.push(localize('chat.tool.commandStderrTruncated', 'Standard error was truncated.'));
		return { stdout: command.stdout, stderr: command.stderr, result: details.join('\n') };
	} catch {
		return undefined;
	}
}
