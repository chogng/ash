import { addDisposableListener, getActiveElement, h } from '../../../../base/browser/dom.js';
import { restoreFocus } from '../../../../base/browser/focus.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { removeAnsiEscapeCodes } from '../../../../base/common/strings.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IBackgroundShellSnapshot } from '../../../../platform/terminal/common/terminal.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { DetachedTerminal } from '../../terminal/browser/detachedTerminal.js';
import { ChatContextKeys } from '../common/actions/chatContextKeys.js';
import './media/sessionBackgroundShellOutputView.css';

const outputViews = new WeakMap<Element, BackgroundShellOutputView>();
type ShellOutput = NonNullable<IBackgroundShellSnapshot['output']>;

export function getFocusedBackgroundShellOutputView(target = getActiveElement()): BackgroundShellOutputView | undefined {
	for (let element = target; element?.isConnected; element = element.parentElement) {
		const view = outputViews.get(element);
		if (view) return view;
	}
	return undefined;
}

function statusLabel(output: ShellOutput): string {
	if (output.exitCode !== undefined) return localize('chat.backgroundShell.exitCode', 'Exited with code {0}', output.exitCode);
	switch (output.status) {
		case 'running': return localize('chat.backgroundShell.running', 'Running');
		case 'exited': return localize('chat.backgroundShell.exited', 'Exited');
		case 'sandboxDenied': return localize('chat.backgroundShell.sandboxDenied', 'Sandbox denied execution');
		case 'cancelled': return localize('chat.backgroundShell.cancelled', 'Cancelled');
		case 'timedOut': return localize('chat.backgroundShell.timedOut', 'Timed out');
		case 'terminated': return localize('chat.backgroundShell.terminated', 'Terminated');
		case 'failed': return localize('chat.backgroundShell.failed', 'Failed');
	}
}

/** Owns a passive terminal screen for the picker’s selected command. */
export class BackgroundShellOutputView extends Disposable {
	readonly element: HTMLElement;
	private readonly region: HTMLElement;
	private readonly state: HTMLElement;
	private readonly message: HTMLElement;
	private readonly stopButton: Button | undefined;
	private readonly screen: DetachedTerminal;
	private output: ShellOutput | undefined;
	private painted: ShellOutput | undefined;
	private ready = false;

	constructor(
		document: Document,
		private readonly command: string,
		stop: (() => void) | undefined,
		readonly closePicker: () => void,
		readonly focusInput: () => void,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextKeyService contexts: IContextKeyService,
		@IAccessibleViewService accessibleViews: IAccessibleViewService,
	) {
		super();
		this.element = h(document, 'section', { className: 'ash-chat-background-shell-output' });
		const header = h(document, 'div', { className: 'ash-chat-background-shell-heading' });
		const commandLabel = h(document, 'code');
		commandLabel.textContent = command;
		this.state = h(document, 'span');
		header.append(commandLabel, this.state);
		if (stop) {
			this.stopButton = this._register(new Button(header, {
				...defaultButtonStyles, size: 'small', presentation: 'secondary', label: localize('chat.backgroundShell.stop', 'Stop Shell'), onClick: stop,
			}));
		}
		this.region = h(document, 'div', { className: 'ash-chat-background-shell-region' });
		this.region.tabIndex = 0;
		this.region.setAttribute('role', 'region');
		this.region.setAttribute('aria-label', localize('chat.backgroundShell.output', 'Background shell output'));
		this.message = h(document, 'div', { className: 'ash-chat-background-shell-message' });
		const terminal = h(document, 'div', { className: 'ash-chat-background-shell-screen' });
		this.region.append(this.message, terminal);
		this.element.append(header, this.region);
		outputViews.set(this.region, this);
		this._register(toDisposable(() => {
			outputViews.delete(this.region);
			this.element.remove();
		}));
		ChatContextKeys.inChatBackgroundShellOutput.bindTo(this._register(contexts.createScoped(this.region))).set(true);
		this._register(addDisposableListener(this.region, 'focus', () => {
			const hint = accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.TerminalChatOutput);
			if (hint) this.region.setAttribute('aria-description', hint);
			else this.region.removeAttribute('aria-description');
		}));
		this.screen = this._register(instantiation.createInstance(DetachedTerminal, terminal));
		this._register(addDisposableListener(this.region, 'keydown', event => {
			if (!this.ready || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
			if (event.key !== 'PageUp' && event.key !== 'PageDown') return;
			event.preventDefault();
			this.screen.xterm.raw.scrollPages(event.key === 'PageUp' ? -1 : 1);
		}));
		this.render(undefined, localize('chat.backgroundShell.loading', 'Reading background shell output…'));
	}

	/** Start after mounting so the shared terminal can measure its layout. */
	initialize(): void {
		void this.screen.initialize().then(() => {
			if (this.isDisposed) return;
			this.ready = true;
			const xterm = this.screen.xterm.raw;
			xterm.options.scrollback = 5000;
			xterm.textarea?.setAttribute('tabindex', '-1');
			this.screen.xterm.write('\x1b[?25l');
			this.paintOutput();
		}, () => {
			// Keep the textual fallback readable if the renderer cannot start.
			if (!this.isDisposed) this.showFallback();
		});
	}

	render(output: ShellOutput | undefined, feedback?: string): void {
		this.output = output;
		this.state.textContent = output ? statusLabel(output) : '';
		this.message.textContent = feedback ?? (output && (output.stdout || output.stderr) ? '' : localize('chat.backgroundShell.noOutput', 'No output yet.'));
		this.message.hidden = !this.message.textContent;
		if (output && this.ready) this.paintOutput();
		else if (output && (output.stdout || output.stderr)) this.showFallback();
	}

	setStopping(stopping: boolean): void {
		this.stopButton?.element.setAttribute('aria-disabled', String(stopping));
	}

	getAccessibleContent(): string {
		const output = this.output;
		return [
			localize('chat.backgroundShell.command', 'Command: {0}', this.command),
			output ? localize('chat.backgroundShell.status', 'Status: {0}', statusLabel(output)) : '',
			output?.stdoutGap || output?.stderrGap ? localize('chat.backgroundShell.gap', 'Earlier output was truncated.') : '',
			output?.stdout ? localize('chat.tool.stdout', 'Standard output') + '\n' + removeAnsiEscapeCodes(output.stdout) : '',
			output?.stderr ? localize('chat.tool.stderr', 'Standard error') + '\n' + removeAnsiEscapeCodes(output.stderr) : '',
			!output?.stdout && !output?.stderr ? this.message.textContent : '',
		].filter(Boolean).join('\n\n');
	}

	focusOutput(): boolean { return restoreFocus(this.region); }

	private showFallback(): void {
		if (!this.output) return;
		this.message.textContent = [this.output.stdout, this.output.stderr].map(removeAnsiEscapeCodes).filter(Boolean).join('\n');
		this.message.hidden = !this.message.textContent;
	}

	private paintOutput(): void {
		const output = this.output;
		if (!output) return;
		const previous = this.painted;
		const append = previous && output.stdout.startsWith(previous.stdout) && output.stderr.startsWith(previous.stderr);
		if (!append && previous) this.screen.xterm.write('\x1b[0m\x1b[2J\x1b[3J\x1b[H');
		const stdout = append ? output.stdout.slice(previous.stdout.length) : output.stdout;
		const stderr = append ? output.stderr.slice(previous.stderr.length) : output.stderr;
		const text = (stdout + stderr).replace(/(?<!\r)\n/g, '\r\n');
		if (text) this.screen.xterm.write(text);
		this.painted = output;
		this.message.hidden = !!(output.stdout || output.stderr);
	}
}
