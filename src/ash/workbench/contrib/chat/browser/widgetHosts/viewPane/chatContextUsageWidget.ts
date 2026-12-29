import { defaultButtonStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import './media/chatContextUsageWidget.css';
import { h, svg } from '../../../../../../base/browser/dom.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { AnchorAlignment, AnchorPosition } from '../../../../../../base/browser/ui/contextview/contextview.js';
import { getHoverDelegate, type IManagedHover } from '../../../../../../base/browser/ui/hover/hoverDelegate.js';
import { ProgressBar } from '../../../../../../base/browser/ui/progressbar/progressbar.js';
import { Disposable, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { onUnexpectedError } from '../../../../../../base/common/errors.js';
import { getNLSLanguage, localize } from '../../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { getContextInputBudget, type ChatContextUsage } from '../../../../../services/chat/common/chatService.js';
import { ChatContextUsageDetails, type IChatContextUsageData } from './chatContextUsageDetails.js';

/** Owns the context meter and its anchored details, using the input's current usage snapshot. */
export class ChatContextUsageWidget extends Disposable {
	readonly domNode: HTMLButtonElement;
	private readonly button: Button;
	private readonly indicator:
		| { readonly bar: ProgressBar; readonly compactTokens: Intl.NumberFormat; }
		| { readonly ring: SVGCircleElement; readonly percentageLabel: HTMLElement; };
	private readonly hover: IManagedHover;
	private readonly hoverContent: HTMLElement;
	private readonly details = this._register(new MutableDisposable<ChatContextUsageDetails>());
	private data: IChatContextUsageData | undefined;

	constructor(container: HTMLElement, presentation: 'bar' | 'ring',
		@IContextViewService private readonly contextViews: IContextViewService,
		@ICommandService private readonly commands: ICommandService,
	) {
		super();
		const document = container.ownerDocument;
		this.button = this._register(new Button(container, {
			...defaultButtonStyles,
			label: '',
			ariaLabel: localize('chat.input.contextUsage', 'Context usage'),
			onClick: () => this.details.value ? this.hideDetails() : this.showDetails(),
		}));
		this.button.hidden = true;
		this.domNode = this.button.element;
		this.domNode.classList.add('ash-chat-context-usage-button');
		this.domNode.setAttribute('aria-haspopup', 'dialog');
		this.domNode.setAttribute('aria-expanded', 'false');
		if (presentation === 'bar') {
			const bar = this._register(new ProgressBar(this.domNode));
			bar.element.setAttribute('aria-hidden', 'true');
			this.indicator = { bar, compactTokens: new Intl.NumberFormat(getNLSLanguage(), { notation: 'compact', maximumFractionDigits: 1 }) };
		} else {
			const ring = createContextRing(this.domNode);
			const percentageLabel = h(document, 'span', { className: 'ash-chat-context-usage-percentage' });
			this.domNode.append(percentageLabel);
			this.indicator = { ring, percentageLabel };
		}
		this.hoverContent = h(document, 'div');
		this.hoverContent.className = 'ash-chat-context-usage-hover';
		this.hover = this._register(getHoverDelegate().setupHover({
			target: this.domNode, content: undefined, appearance: { compact: presentation === 'bar' },
		}));
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 95, name: `chatContextUsage-${type}-${generateUuid()}`,
				getProvider: () => {
					const details = this.details.value?.domNode;
					const focused = document.activeElement;
					if (!focused || !details?.contains(focused)) return undefined;
					const detailsText = details.innerText;
					return new AccessibleContentProvider(AccessibleViewProviderId.SessionsChat, { type }, () => type === AccessibleViewType.View
						? detailsText
						: localize('chat.input.contextDetailsHelp', 'Context usage details show the estimated token count and a breakdown by category. Percentages use the automatic compaction budget when available, otherwise the model context window. Activate See detailed breakdown to open Usage settings for context details and accumulated chat usage. Press Escape to return to the context usage button. Use Tab to reach the button or leave the details.'),
						() => details.isConnected ? details.focus() : this.button.focus(), AccessibilityVerbositySettingId.Chat);
				},
			}));
		}
	}

	update(usage: ChatContextUsage | undefined, modelContextWindow?: number): void {
		if (this.isDisposed) return;
		const capacity = usage && (getContextInputBudget(usage) ?? modelContextWindow);
		if (!usage || !Number.isFinite(usage.estimatedTokens) || usage.estimatedTokens < 0
			|| capacity === undefined || !Number.isFinite(capacity) || capacity <= 0) {
			if (!this.data) return;
			this.data = undefined;
			this.button.hidden = true;
			if ('ring' in this.indicator) this.indicator.percentageLabel.textContent = '';
			this.domNode.setAttribute('aria-label', localize('chat.input.contextUsage', 'Context usage'));
			this.hideDetails();
			this.hover.hide();
			this.hover.update(undefined);
			return;
		}
		if (this.data?.usage === usage && this.data.capacity === capacity) return;
		const fraction = Math.min(1, usage.estimatedTokens / capacity);
		const percentage = fraction * 100;
		this.data = { usage, capacity, percentage };
		const rounded = Math.round(percentage);
		const tokens = usage.estimatedTokens.toLocaleString();
		const limit = capacity.toLocaleString();
		if ('bar' in this.indicator) {
			const { bar, compactTokens } = this.indicator;
			bar.value = fraction;
			this.hoverContent.textContent = localize('chat.input.contextMeterHover', 'Context {0} / {1} ({2}%)', compactTokens.format(usage.estimatedTokens), compactTokens.format(capacity), rounded);
		} else {
			const { ring, percentageLabel } = this.indicator;
			ring.classList.toggle('empty', percentage === 0);
			ring.setAttribute('stroke-dasharray', `${percentage} ${100 - percentage}`);
			percentageLabel.textContent = `${rounded}%`;
			this.hoverContent.textContent = localize('chat.input.contextUsageHover', 'Context budget: {0}%\nEstimated input tokens: {1} / {2}', rounded, tokens, limit);
		}
		this.domNode.classList.toggle('warning', percentage >= 75 && percentage < 90);
		this.domNode.classList.toggle('error', percentage >= 90);
		this.domNode.setAttribute('aria-label', localize('chat.input.contextUsageLabel', 'Context budget: {0}%, estimated input {1} of {2} tokens', rounded, tokens, limit));
		this.hover.update(this.details.value ? undefined : this.hoverContent);
		this.details.value?.update(this.data);
		this.button.hidden = false;
	}

	showDetails(): boolean {
		if (!this.data || this.isDisposed || this.domNode.hidden) return false;
		if (this.details.value) {
			this.details.value.domNode.focus({ preventScroll: true });
			return true;
		}
		const details = new ChatContextUsageDetails(this.domNode.ownerDocument, () => {
			this.hideDetails();
			void this.commands.executeCommand('workbench.action.openManagement', 'chat-usage').catch(onUnexpectedError);
		});
		details.update(this.data);
		this.details.value = details;
		this.hover.hide();
		this.hover.update(undefined);
		this.domNode.setAttribute('aria-controls', details.domNode.id);
		const shown = this.contextViews.show({
			anchor: this.domNode, content: details.domNode,
			anchorPosition: AnchorPosition.Above, anchorAlignment: AnchorAlignment.Right,
			isMenu: true, dropdownTrigger: this.domNode,
			// The usage dialog is non-modal. A click in the composer must also place the caret.
			blockOutsidePointer: false, dismissOnFocusOut: true,
			onHide: () => {
				this.details.clear();
				this.domNode.removeAttribute('aria-controls');
				this.hover.update(this.data ? this.hoverContent : undefined);
			},
		});
		if (shown) details.domNode.focus({ preventScroll: true });
		return shown;
	}

	override dispose(): void {
		this.hideDetails();
		super.dispose();
	}

	private hideDetails(): void {
		if (this.details.value) this.contextViews.hide();
	}
}

function createContextRing(container: HTMLElement): SVGCircleElement {
	const document = container.ownerDocument;
	const ring = svg(document, 'svg', { attributes: { viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' } });
	ring.classList.add('ash-chat-context-usage-ring');
	const track = svg(document, 'circle', { attributes: { cx: '8', cy: '8', r: '6', pathLength: '100' } });
	track.classList.add('ash-chat-context-usage-track');
	const value = svg(document, 'circle', { attributes: { cx: '8', cy: '8', r: '6', pathLength: '100' } });
	value.classList.add('ash-chat-context-usage-value');
	ring.append(track, value);
	container.append(ring);
	return value;
}
