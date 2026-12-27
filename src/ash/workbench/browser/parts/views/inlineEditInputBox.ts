import './media/inlineEditInputBox.css';
import { addDisposableListener, getActiveElement } from '../../../../base/browser/dom.js';
import { InputBox, type InputSelection } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import Severity from '../../../../base/common/severity.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { IEditableData } from '../../../common/views.js';

export interface IInlineEditInputBoxOptions {
	readonly ariaLabel: string;
	readonly value?: string;
	readonly selection?: InputSelection;
	readonly presentation?: 'compact' | 'inline';
	/** Allow host shortcuts outside text navigation. Tree rows consume all keys while editing. */
	readonly allowKeybindings?: boolean;
	readonly validation?: 'live' | 'submit';
	readonly acceptOnBlur?: boolean;
	/** Keep a failed draft even if focus moved during the save. */
	readonly keepDraftOnBlurAfterError?: boolean;
}

/** Rename only on explicit submission. Tree editors keep live validation and accept on blur. */
export const inlineRenameOptions = {
	presentation: 'inline',
	allowKeybindings: true,
	validation: 'submit',
	acceptOnBlur: false,
} as const;

export function renameData(options: {
	readonly name: string;
	readonly validate: (name: string) => string | undefined;
	readonly rename: (name: string) => Promise<void>;
	readonly finish: (restoreFocus: boolean) => void;
}): IEditableData {
	return {
		startingValue: options.name,
		validationMessage: value => {
			const content = options.validate(value.trim());
			return content ? { content, severity: Severity.Error } : null;
		},
		save: async value => {
			const name = value.trim();
			if (name !== options.name) await options.rename(name);
		},
		onFinish: (_value, _success, restoreFocus) => options.finish(restoreFocus),
	};
}

/** Owns one temporary input, with one terminal submit/cancel callback. */
export class InlineEditInputBox extends Disposable {
	public readonly inputBox: InputBox;
	private readonly submitListener = this._register(new MutableDisposable());
	private menuOpen = false;
	private saving = false;
	private readonly suspendedListeners = this._register(new DisposableStore());
	private suspended?: {
		focused: boolean;
		readonly start: number;
		readonly end: number;
		readonly direction: 'forward' | 'backward' | 'none';
		readonly scrollLeft: number;
	};

	get isSaving(): boolean { return this.saving; }

	constructor(
		private container: HTMLElement,
		private readonly editableData: IEditableData,
		private readonly options: IInlineEditInputBoxOptions,
		@IContextMenuService contextMenus: IContextMenuService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.inputBox = this._register(new InputBox(container, {
			inputBoxStyles: defaultInputBoxStyles,
			presentation: options.presentation ?? 'compact',
			ariaLabel: options.ariaLabel,
			placeholder: editableData.placeholder ?? undefined,
		}));
		this.inputBox.element.classList.add('ash-inline-edit-input');
		const input = this.inputBox.inputElement;
		this.inputBox.value = options.value ?? editableData.startingValue ?? '';
		this._register(this.inputBox.onDidChange(() => {
			if (options.validation === 'submit') {
				input.setCustomValidity('');
				this.inputBox.showValidation('');
			} else {
				this.validate();
			}
		}));
		this._register(this.inputBox.onKeyDown(event => {
			const finish = !event.isComposing && (event.key === 'Enter' || event.key === 'Escape');
			// Keep text navigation inside the input when embedded in a toolbar.
			if (!options.allowKeybindings || finish || ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
				event.stopPropagation();
			}
			if (finish) {
				event.preventDefault();
				void this.finish(event.key === 'Enter');
			}
		}));
		this._register(this.inputBox.onDidBlur(() => {
			if (!this.menuOpen && !this.suspended) void this.finish(options.acceptOnBlur !== false, true);
		}));
		this._register(contextMenus.onDidShowContextMenu(() => {
			this.menuOpen = getActiveElement(input.ownerDocument) === input;
		}));
		this._register(contextMenus.onDidHideContextMenu(() => {
			const restoreFocus = this.menuOpen;
			this.menuOpen = false;
			if (restoreFocus && !this.isDisposed && !this.suspended) { this.inputBox.focus(); }
		}));
		this.listenForSubmit();
		this.inputBox.focus();
		this.inputBox.select(options.selection);
		// Selecting a clipped label scrolls to the end by default.
		if (options.presentation === 'inline' && !options.selection) input.scrollLeft = 0;
		if (options.validation !== 'submit') this.validate();
	}

	private listenForSubmit(): void {
		this.submitListener.value = addDisposableListener(this.container, 'submit', event => {
			event.preventDefault();
			void this.finish(true);
		});
	}

	/** Detach before a list recycles the row. The same input owns the draft, validation and pending save. */
	suspend(): void {
		if (this.isDisposed || this.suspended) return;
		const input = this.inputBox.inputElement;
		this.suspended = {
			focused: this.menuOpen || getActiveElement(input.ownerDocument) === input,
			start: input.selectionStart ?? input.value.length,
			end: input.selectionEnd ?? input.value.length,
			direction: input.selectionDirection ?? 'none',
			scrollLeft: input.scrollLeft,
		};
		this.submitListener.clear();
		this.inputBox.element.remove();
		// Ignore blur caused by removal, but honor a subsequent interaction elsewhere, even during a save.
		const leave = () => {
			if (this.menuOpen || !this.suspended) return;
			this.suspended.focused = false;
			void this.finish(this.options.acceptOnBlur !== false, true);
		};
		this.suspendedListeners.add(addDisposableListener(input.ownerDocument, 'focusin', leave));
		this.suspendedListeners.add(addDisposableListener(input.ownerDocument, 'pointerdown', leave, true));
	}

	/** Restore only after the row has been inserted, without scrolling the viewport back to it. */
	resume(container = this.container): void {
		const state = this.suspended;
		if (!state || this.isDisposed || !container.isConnected) return;
		this.container = container;
		this.listenForSubmit();
		this.suspendedListeners.clear();
		const input = this.inputBox.inputElement;
		this.container.append(this.inputBox.element);
		this.suspended = undefined;
		if (state.focused && !this.menuOpen && getActiveElement(input.ownerDocument) === input.ownerDocument.body) {
			this.inputBox.focus({ preventScroll: true });
		}
		input.setSelectionRange(state.start, state.end, state.direction);
		input.scrollLeft = state.scrollLeft;
	}

	private validate(): boolean {
		const message = this.editableData.validationMessage(this.inputBox.value);
		const submit = this.options.validation === 'submit';
		this.inputBox.showValidation(message?.content ?? '', submit ? 'accessible' : 'inline');
		if (submit && message?.severity === Severity.Error) {
			this.inputBox.inputElement.setCustomValidity(message.content);
			this.inputBox.inputElement.reportValidity();
		}
		return message?.severity !== Severity.Error;
	}

	private async finish(accept: boolean, blurred = false): Promise<void> {
		if (this.isDisposed || this.saving) return;
		const success = accept && this.validate();
		if (accept && !success && !blurred) return;
		const value = this.inputBox.value;
		const input = this.inputBox.inputElement;
		if (success && this.editableData.save) {
			this.saving = this.inputBox.readOnly = true;
			try {
				await this.editableData.save(value);
			} catch (error) {
				if (this.isDisposed) return;
				this.saving = this.inputBox.readOnly = false;
				this.notifications.error(toErrorMessage(error));
				const focused = this.suspended?.focused ?? getActiveElement(input.ownerDocument) === input;
				if (!focused && !this.options.keepDraftOnBlurAfterError) {
					await this.close(value, false, false);
				}
				return;
			}
			if (this.isDisposed) return;
		}
		const restoreFocus = !blurred && getActiveElement(input.ownerDocument) === input;
		await this.close(value, success, restoreFocus);
	}

	private async close(value: string, success: boolean, restoreFocus: boolean): Promise<void> {
		this.dispose();
		try {
			await this.editableData.onFinish(value, success, restoreFocus);
		} catch (error) {
			this.notifications.error(toErrorMessage(error));
		}
	}
}
