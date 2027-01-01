import type { IAction } from '../../../../base/common/actions.js';
import { Action } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { FloatingToolbar } from '../../../../platform/actions/browser/floatingToolbar.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';

const meetingsFloatingToolbarMenu = new MenuId('MeetingsFloatingToolbar');

export interface MeetingActionOptions {
	readonly iconOnly?: boolean;
	readonly checked?: boolean;
	readonly enabled?: boolean;
	readonly class?: string;
}

export function createMeetingAction(
	id: string,
	label: string,
	icon: Icon | undefined,
	run: () => void | Promise<void>,
	options?: MeetingActionOptions,
): Action & { readonly iconOnly: boolean; } {
	const item = new Action(
		'sessions.meetings.toolbar.' + id,
		label,
		options?.class ?? '',
		options?.enabled ?? true,
		() => run(),
	);
	item.icon = icon;
	item.tooltip = label;
	if (options?.checked !== undefined) {
		item.checked = options.checked;
	}
	return Object.assign(item, { iconOnly: options?.iconOnly ?? false });
}

/** Shared bottom floating control bar for meeting notes and live call workspaces. */
export class MeetingFloatingToolbar extends Disposable {
	readonly toolbar: FloatingToolbar;
	private actionStore = this._register(new DisposableStore());

	constructor(
		host: HTMLElement,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.toolbar = this._register(instantiation.createInstance(FloatingToolbar, host, {
			menuId: meetingsFloatingToolbarMenu,
			position: 'bottom-center',
			ariaLabel: localize('meetings.controls', 'Meeting controls'),
		}));
	}

	get root(): HTMLElement {
		return this.toolbar.root;
	}

	get element(): HTMLElement {
		return this.toolbar.element;
	}

	setActions(
		primary: readonly IAction[],
		secondary: readonly IAction[] = [],
		trailing: readonly IAction[] = [],
	): void {
		const previous = this.actionStore;
		const next = new DisposableStore();
		for (const item of [...primary, ...secondary, ...trailing]) {
			if (item instanceof Action) {
				next.add(item);
			}
		}
		this.toolbar.setActions(primary, secondary, trailing);
		this.actionStore = next;
		this._register(next);
		previous.dispose();
	}

	setHidden(hidden: boolean): void {
		this.toolbar.root.hidden = hidden;
	}

	focusAction(id: string): void {
		this.toolbar.actions.getActionAnchor('sessions.meetings.toolbar.' + id)?.focus();
	}
}
