import { addDisposableListener, h, isHTMLElement } from '../../../../base/browser/dom.js';
import { restoreFocus } from '../../../../base/browser/focus.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorPosition, ContextViewFocusRestore, ContextViewHideReason } from '../../../../base/browser/ui/contextview/contextview.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ITerminalProcessService, type IBackgroundShell, type IBackgroundShellSnapshot, type IBackgroundShellSource } from '../../../../platform/terminal/common/terminal.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { BackgroundShellOutputView } from './sessionBackgroundShellOutputView.js';
import './media/sessionBackgroundShellsControl.css';

export function getBackgroundShellsPillAccessibilityHelp(): string {
	return localize('chat.backgroundShell.help', 'The Background Shells button above the chat input opens a list of active commands. Use Up and Down Arrow to select a shell, then Enter or Right Arrow to open its details. Left Arrow or Escape returns to the list. Escape from the list returns to the button. The details show the command, its status and read-only terminal output. Use Stop Shell to stop the selected command. From its output, use {0} to read a plain-text snapshot. Close the snapshot to return to the chat input.', '<keybinding:editor.action.accessibleView>');
}

/** Discovers work from the execution owner and holds one picker for the visible conversation. */
export class SessionBackgroundShellsControl extends Disposable {
	readonly element: HTMLElement;
	private readonly trigger: Button;
	private readonly picker = this._register(new MutableDisposable<BackgroundShellPicker>());
	private readonly schedule = this._register(new RunOnceScheduler(() => void this.refresh(), 1000));
	private source: { readonly id: IBackgroundShellSource; readonly abort: AbortController; } | undefined;
	private reading: AbortSignal | undefined;
	private commands: readonly IBackgroundShell[] = [];
	private active = false;
	private readonly stopping = new Set<string>();

	constructor(
		document: Document,
		private readonly contextView: IContextViewService,
		private readonly focusInput: () => void,
		@ITerminalProcessService private readonly terminals: ITerminalProcessService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.element = h(document, 'div', { className: 'ash-chat-background-shells' });
		this.element.hidden = true;
		this.trigger = this._register(new Button(this.element, {
			...defaultButtonStyles, icon: Lxicon.terminal, size: 'small', presentation: 'secondary',
			label: localize('chat.backgroundShell.title', 'Background Shells'),
			onClick: () => this.toggle(),
		}));
		this.trigger.domNode.setAttribute('aria-haspopup', 'dialog');
		this.trigger.domNode.setAttribute('aria-expanded', 'false');
		this._register(toDisposable(() => {
			this.source?.abort.abort();
			this.element.remove();
		}));
	}

	setSource(source: IBackgroundShellSource | undefined, active: boolean): void {
		const previous = this.source?.id;
		const changed = source?.sessionId !== previous?.sessionId || source?.threadId !== previous?.threadId;
		if (changed) {
			this.source?.abort.abort();
			this.source = source ? { id: source, abort: new AbortController() } : undefined;
			this.picker.clear();
			this.commands = [];
			this.element.hidden = true;
			this.stopping.clear();
		}
		const activeChanged = this.active !== active;
		this.active = active;
		if (this.source && (changed || activeChanged)) this.schedule.schedule(0);
	}

	private toggle(): void {
		if (this.picker.value) {
			this.picker.clear();
			return;
		}
		if (!this.commands.length) return;
		this.trigger.focus();
		const picker = new BackgroundShellPicker(
			this.trigger.domNode, this.contextView, this.instantiation, this.focusInput,
			() => this.schedule.schedule(0),
			this.terminals.stopBackgroundShell ? shell => void this.stop(shell) : undefined,
			() => {
				if (this.picker.value === picker) this.picker.clear();
				this.trigger.domNode.setAttribute('aria-expanded', 'false');
			},
		);
		this.picker.value = picker;
		picker.render(this.commands, undefined, this.stopping);
		if (!picker.open()) {
			this.picker.clear();
			return;
		}
		this.trigger.domNode.setAttribute('aria-expanded', 'true');
	}

	private async stop(command: IBackgroundShell): Promise<void> {
		const source = this.source;
		const key = command.commandSessionId;
		if (!source || !this.terminals.stopBackgroundShell || this.stopping.has(key)) return;
		this.stopping.add(key);
		if (this.picker.value?.selected === key) this.picker.value.setStopping(true);
		try {
			const stopped = await this.terminals.stopBackgroundShell(source.id, key);
			if (source !== this.source || this.isDisposed) return;
			status(stopped ? localize('chat.backgroundShell.stopRequested', 'Stopping background shell.') : localize('chat.backgroundShell.alreadyFinished', 'The background shell already finished.'));
		} catch {
			if (source === this.source && !this.isDisposed) {
				this.stopping.delete(key);
				if (this.picker.value?.selected === key) this.picker.value.setStopping(false);
				this.notifications.error(localize('chat.backgroundShell.stopFailed', 'Could not stop the background shell.'));
			}
		} finally {
			if (source === this.source && !this.isDisposed) this.schedule.schedule(0);
		}
	}

	private async refresh(): Promise<void> {
		const source = this.source;
		if (!source || !this.terminals.backgroundShells || this.reading === source.abort.signal) return;
		const signal = this.reading = source.abort.signal;
		const selected = this.picker.value?.selected;
		try {
			const snapshot = await this.terminals.backgroundShells(source.id, selected, signal);
			if (signal.aborted) return;
			this.commands = snapshot.commands;
			for (const id of this.stopping) {
				if (!this.commands.some(command => command.commandSessionId === id)) this.stopping.delete(id);
			}
			const current = this.picker.value;
			const hadFocus = this.trigger.domNode === this.element.ownerDocument.activeElement || current?.hasFocus;
			if (this.commands.length) {
				const label = localize('chat.backgroundShell.count', 'Background Shells ({0})', this.commands.length);
				if (this.trigger.label !== label) this.trigger.label = label;
				this.element.hidden = false;
				current?.render(this.commands, selected === current.selected ? snapshot.output : undefined, this.stopping);
			} else {
				this.picker.clear();
				this.element.hidden = true;
				if (hadFocus) this.focusInput();
			}
		} catch {
			if (!signal.aborted) {
				const current = this.picker.value;
				const hadFocus = this.trigger.domNode === this.element.ownerDocument.activeElement || current?.hasFocus;
				this.commands = [];
				this.picker.clear();
				this.element.hidden = true;
				if (hadFocus) this.focusInput();
			}
		} finally {
			if (this.reading === signal) this.reading = undefined;
			if (!signal.aborted && (this.active || this.commands.length || this.picker.value)) {
				this.schedule.schedule(selected !== this.picker.value?.selected ? 0 : 1000);
			}
		}
	}
}

interface ShellRow {
	readonly button: Button;
	readonly elapsed: HTMLElement;
	command: IBackgroundShell;
}

/** A single anchored picker. The selected terminal exists only while its details are open. */
class BackgroundShellPicker extends Disposable {
	private readonly root: HTMLElement;
	private readonly list: HTMLElement;
	private readonly details: HTMLElement;
	private readonly output = this._register(new MutableDisposable<BackgroundShellOutputView>());
	private readonly rows = new Map<string, ShellRow>();
	private firstFocus: string | undefined;
	private selection: string | undefined;
	private showing = false;

	get selected(): string | undefined { return this.selection; }
	get hasFocus(): boolean { return this.root.contains(this.root.ownerDocument.activeElement); }

	constructor(
		private readonly anchor: HTMLElement,
		private readonly contextView: IContextViewService,
		private readonly instantiation: IInstantiationService,
		private readonly focusInput: () => void,
		private readonly selectionChanged: () => void,
		private readonly stop: ((shell: IBackgroundShell) => void) | undefined,
		private readonly onClose: () => void,
	) {
		super();
		const document = anchor.ownerDocument;
		this.root = h(document, 'div', { className: 'ash-chat-background-shell-picker' });
		this.root.setAttribute('role', 'dialog');
		this.root.setAttribute('aria-label', localize('chat.backgroundShell.title', 'Background Shells'));
		this.list = h(document, 'div', { className: 'ash-chat-background-shell-list' });
		this.list.setAttribute('role', 'group');
		this.list.setAttribute('aria-label', localize('chat.backgroundShell.commands', 'Background commands'));
		this.details = h(document, 'div', { className: 'ash-chat-background-shell-details' });
		this.details.hidden = true;
		this.root.append(this.list, this.details);
		this._register(addDisposableListener(this.root, 'keydown', event => this.onKeyDown(event)));
		this._register(addDisposableListener(this.root, 'focusout', event => {
			if (isHTMLElement(event.relatedTarget) && !this.root.contains(event.relatedTarget) && event.relatedTarget !== this.anchor) this.close();
		}));
	}

	open(): boolean {
		this.showing = this.contextView.show({
			anchor: this.anchor,
			content: this.root,
			presentation: 'menu',
			anchorPosition: AnchorPosition.Above,
			focusRestore: ContextViewFocusRestore.None,
			onEscape: () => {
				if (!this.selection) return false;
				this.closeDetails(true);
				return true;
			},
			onHide: reason => {
				this.showing = false;
				this.onClose();
				if (reason === ContextViewHideReason.Escape) restoreFocus(this.anchor);
			},
		});
		if (this.showing) this.focusRow(this.firstFocus);
		return this.showing;
	}

	override dispose(): void {
		this.close();
		for (const row of this.rows.values()) row.button.dispose();
		this.rows.clear();
		super.dispose();
	}

	render(commands: readonly IBackgroundShell[], output: IBackgroundShellSnapshot['output'], stopping: ReadonlySet<string>): void {
		const keys = new Set(commands.map(command => command.commandSessionId));
		const lostFocus = this.hasFocus && (!this.firstFocus || !keys.has(this.firstFocus));
		for (const [id, row] of this.rows) {
			if (!keys.has(id)) {
				row.button.dispose();
				this.rows.delete(id);
			}
		}
		if (!this.firstFocus || !keys.has(this.firstFocus)) this.firstFocus = commands[0]?.commandSessionId;
		const missingDetails = !!this.selection && !keys.has(this.selection);
		let cursor = this.list.firstElementChild;
		for (const command of commands) {
			const id = command.commandSessionId;
			let row = this.rows.get(id);
			if (!row) {
				const button = new Button(this.list, {
					...defaultButtonStyles, label: command.command, icon: Lxicon.terminal, size: 'small', presentation: 'quiet',
					onClick: () => this.openDetails(id),
				});
				const elapsed = h(this.root.ownerDocument, 'span', { className: 'ash-chat-background-shell-elapsed' });
				button.domNode.classList.add('ash-chat-background-shell-row');
				button.domNode.title = command.command;
				button.domNode.append(elapsed);
				row = { button, elapsed, command };
				this.rows.set(id, row);
			}
			row.command = command;
			const element = row.button.domNode;
			element.tabIndex = id === this.firstFocus ? 0 : -1;
			element.setAttribute('aria-expanded', String(id === this.selection));
			if (element !== cursor) this.list.insertBefore(element, cursor);
			cursor = element.nextElementSibling;
			const seconds = Math.floor(command.elapsedMillis / 1000);
			const elapsed = localize('chat.backgroundShell.elapsed', '{0}s', seconds);
			if (row.elapsed.textContent !== elapsed) row.elapsed.textContent = elapsed;
		}
		if (missingDetails) this.closeDetails(this.hasFocus || lostFocus);
		else if (lostFocus) this.focusRow(this.firstFocus);
		if (output?.commandSessionId === this.selection) this.output.value?.render(output);
		this.setStopping(!!this.selection && stopping.has(this.selection));
	}

	setStopping(stopping: boolean): void { this.output.value?.setStopping(stopping); }

	private close(): void {
		if (this.showing) this.contextView.hide();
	}

	private openDetails(id: string): void {
		const shell = this.rows.get(id)?.command;
		if (!shell) return;
		if (this.selection === id) {
			this.output.value?.focusOutput();
			return;
		}
		this.closeDetails(false);
		this.firstFocus = this.selection = id;
		const stop = this.stop;
		const output = this.instantiation.createInstance(
			BackgroundShellOutputView, this.root.ownerDocument, shell.command, stop ? () => stop(shell) : undefined,
			() => this.close(), this.focusInput,
		);
		this.output.value = output;
		this.details.append(output.element);
		this.details.hidden = false;
		this.root.classList.add('has-details');
		this.rows.get(id)?.button.domNode.setAttribute('aria-expanded', 'true');
		this.contextView.layout();
		output.initialize();
		output.focusOutput();
		this.selectionChanged();
	}

	private closeDetails(focus: boolean): void {
		const previous = this.selection;
		this.selection = undefined;
		this.output.clear();
		this.details.hidden = true;
		this.root.classList.remove('has-details');
		if (previous) this.rows.get(previous)?.button.domNode.setAttribute('aria-expanded', 'false');
		if (focus) this.focusRow(previous && this.rows.has(previous) ? previous : this.firstFocus);
		if (this.showing) this.contextView.layout();
	}

	private focusRow(id: string | undefined): void {
		if (!id) return;
		this.firstFocus = id;
		for (const [key, row] of this.rows) row.button.domNode.tabIndex = key === id ? 0 : -1;
		this.rows.get(id)?.button.focus();
	}

	private onKeyDown(event: KeyboardEvent): void {
		if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
		if (event.key === 'ArrowLeft' && this.selection) {
			event.preventDefault();
			this.closeDetails(true);
			return;
		}
		if (!this.list.contains(event.target as Node) || !this.firstFocus) return;
		const order = [...this.list.children];
		const index = order.indexOf(this.rows.get(this.firstFocus)!.button.domNode);
		switch (event.key) {
			case 'ArrowRight': this.openDetails(this.firstFocus); break;
			case 'ArrowDown': this.focusElement(order[(index + 1) % order.length]); break;
			case 'ArrowUp': this.focusElement(order[(index - 1 + order.length) % order.length]); break;
			case 'Home': this.focusElement(order[0]); break;
			case 'End': this.focusElement(order.at(-1)); break;
			default: return;
		}
		event.preventDefault();
	}

	private focusElement(element: Element | undefined): void {
		for (const [id, row] of this.rows) {
			if (row.button.domNode === element) {
				this.focusRow(id);
				return;
			}
		}
	}
}
