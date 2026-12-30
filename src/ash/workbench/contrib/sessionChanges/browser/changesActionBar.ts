import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IChangesPickerState } from '../../sessions/common/changesViewService.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button, ButtonWithDropdown } from '../../../../base/browser/ui/button/button.js';
import { createLoadingSpinner } from '../../../../base/browser/ui/loadingSpinner/loadingSpinner.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, observableValue } from '../../../../base/common/observable.js';
import type { IMenuService } from '../../../../platform/actions/common/actions.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { Menus } from '../../sessions/browser/menus.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import type { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { IEditorPart } from '../../../browser/parts/editor/editorPart.js';
import { type ISessionChangeset, SessionChangesetOperationScope as Scope, SessionChangesetOperationStatus as Status } from '../../../services/sessions/common/session.js';

export const CHANGES_OPERATIONS_DROPDOWN_PRIMARY_GROUP = 'primary';
export const CHANGES_HEADER_ACTIONS_ID = 'workbench.changesView.headerActions';
export const ChangesHasActionsContext = new RawContextKey<boolean>('sessions.changes.hasActions', false);

interface ChangesBarAction extends IAction {
	readonly opensDialog?: boolean;
}

export const IChangesPullRequestService = createDecorator<IChangesPullRequestService>('changesPullRequestService');

export interface IChangesPullRequestService {
	readonly _serviceBrand: undefined;
	getActions(resource: URI, state: IObservable<IChangesPickerState>, lifetime: DisposableStore): IObservable<readonly IAction[]>;
}

type OperationSource = Pick<ISessionChangeset, 'operations' | 'invokeOperation'> & Partial<Pick<ISessionChangeset, 'isEnabled' | 'isLoadingChanges'>>;

export function getChangesToolbarDropdownActions(actions: readonly IAction[]): IAction[] {
	const result: IAction[] = [];
	for (const action of actions) {
		if (action instanceof SubmenuAction) {
			result.push(...action.actions.filter(entry => !(entry instanceof Separator)));
		}
	}
	return result;
}

/** The pane owns execution so rebuilding its title cannot launch a second request. */
export class ChangesActionModel extends Disposable {
	private readonly pullRequests = this._register(new DisposableStore());
	private readonly pullRequestActions = observableValue<IObservable<readonly IAction[]> | undefined>(this, undefined);

	bindPullRequests(service: IChangesPullRequestService | undefined, resource?: URI, state?: IObservable<IChangesPickerState>): void {
		this.pullRequests.clear();
		this.pullRequestActions.set(service && resource && state ? service.getActions(resource, state, this.pullRequests) : undefined);
	}

	private readonly menus = this._register(new DisposableStore());
	private readonly contributions = observableValue<{ primary?: IAction; groups: IAction[][]; }>(this, { groups: [] });
	private readonly source = observableValue<OperationSource | undefined>(this, undefined);
	private readonly running = observableValue<IAction | undefined>(this, undefined);

	readonly state = derived(reader => {
		const source = this.source.read(reader);
		const pending = this.running.read(reader);
		const menu = this.contributions.read(reader);
		const requests = this.pullRequestActions.read(reader)?.read(reader) ?? [];
		const available = source && source.isEnabled?.read(reader) !== false && !source.isLoadingChanges?.read(reader);
		const operations = available ? source.operations.read(reader).filter(op => op.scopes.includes(Scope.Changeset)) : [];
		const groups = new Map<string | undefined, IAction[]>();
		const running: IAction[] = pending ? [pending] : [];
		for (const op of operations) {
			if (!source || op.id === pending?.id) continue;
			const action: IAction = {
				id: op.id, label: op.label, tooltip: op.description ?? op.label, icon: op.icon,
				enabled: op.status !== Status.Disabled, run: () => source.invokeOperation(op.id),
			};
			if (op.status === Status.Running) {
				running.push(action);
			} else {
				const group = groups.get(op.group) ?? [];
				group.push(action);
				groups.set(op.group, group);
			}
		}
		const busy = running.length > 0;
		const primary = menu.primary && menu.primary.id !== pending?.id ? [menu.primary] : [];
		const rest = menu.groups.map(group => group.filter(item => item.id !== pending?.id));
		const actions: ChangesBarAction[] = Separator.join(running, primary, [...requests], ...groups.values(), ...rest).map(action => action instanceof Separator ? action : {
			id: action.id, label: action.label, tooltip: action.tooltip, icon: action.icon, enabled: !busy && action.enabled,
			opensDialog: requests.includes(action),
			run: async (anchor?: unknown) => {
				if (this.isDisposed || busy || this.running.get() || !action.enabled || source !== this.source.get()
					|| menu !== this.contributions.get() || !this.state.get().actions.some(current => current.id === action.id && current.enabled)) return;
				if (requests.includes(action)) {
					if (this.pullRequestActions.get()?.get().includes(action)) await action.run(anchor);
					return;
				}
				this.running.set(action);
				try {
					await action.run();
				} finally {
					if (this.running.get() === action) this.running.set(undefined);
				}
			},
		});
		return { actions, busy };
	});

	bindMenus(service: IMenuService, context: IContextKeyService, session: unknown): void {
		this.menus.clear();
		const toolbar = this.menus.add(service.createMenu(Menus.AgentsChangesToolbar, context));
		const dropdown = this.menus.add(service.createMenu(Menus.ChangesOperationsDropdown, context));
		const update = () => {
			const options = { arg: session };
			const groups = dropdown.getActions(options);
			const first = groups.find(([group]) => group === CHANGES_OPERATIONS_DROPDOWN_PRIMARY_GROUP)?.[1][0];
			const primary = first instanceof SubmenuAction ? first.actions[0] : first;
			const rest = groups.map(([, items]) => items.flatMap(item => item instanceof SubmenuAction ? [...item.actions] : [item])
				.filter(item => item !== primary));
			const items = toolbar.getActions(options).flatMap(([, entries]) => entries);
			rest.push(items.filter(item => !(item instanceof SubmenuAction)), getChangesToolbarDropdownActions(items));
			this.contributions.set({ primary, groups: rest });
		};
		this.menus.add(toolbar.onDidChange(update));
		this.menus.add(dropdown.onDidChange(update));
		update();
	}

	clear(): void {
		this.menus.clear();
		this.contributions.set({ groups: [] });
		this.source.set(undefined);
		this.running.set(undefined);
	}

	setSource(source: OperationSource): void {
		this.source.set(source);
	}
}

export class ChangesActionsBar extends Disposable {
	private readonly control = this._register(new MutableDisposable<Button | ButtonWithDropdown>());
	private tabbable = false;

	constructor(container: HTMLElement, source: ChangesActionModel, menus: IContextMenuService, notifications: INotificationService) {
		super();
		container.classList.remove('icon');
		container.classList.add('ash-changes-actions-bar');
		this._register(toDisposable(() => container.classList.remove('ash-changes-actions-bar')));
		this._register(autorun(reader => {
			const { actions, busy } = source.state.read(reader);
			const primary = actions[0];
			const focused = container.contains(container.ownerDocument.activeElement);
			this.control.clear();
			container.hidden = !primary;
			container.setAttribute('aria-busy', String(busy));
			if (!primary) return;
			const wrap = (action: ChangesBarAction): IAction => action instanceof Separator ? action : {
				...action, label: action.opensDialog ? action.tooltip : action.label,
				run: async () => {
					if (this.isDisposed || source.state.get().actions !== actions || busy || !action.enabled) return;
					try {
						await action.run(container);
					} catch (error) {
						if (!isCancellationError(error)) notifications.error(error instanceof Error ? error : String(error));
					}
				},
			};
			const entries = actions.map(wrap);
			const options = {
				label: primary.label, title: primary.tooltip, icon: busy ? undefined : primary.icon,
				enabled: primary.enabled, size: 'small', presentation: 'primary',
			} as const;
			const control = this.control.value = entries.length > 1
				? new ButtonWithDropdown(container, { ...options, contextMenuProvider: menus, actions: entries, addPrimaryActionToDropdown: false })
				: new Button(container, options);
			const button = control instanceof Button ? control : control.primaryButton;
			if (primary.opensDialog) {
				button.element.setAttribute('aria-haspopup', 'dialog');
				button.element.setAttribute('aria-label', primary.tooltip);
			}
			if (control instanceof ButtonWithDropdown) control.dropdownButton.enabled = !busy;
			if (busy) button.element.prepend(createLoadingSpinner(container.ownerDocument));
			control.onDidClick(() => void entries[0].run());
			this.setTabbable(this.tabbable);
			if (focused) this.focus();
		}));
	}

	setTabbable(tabbable: boolean): void {
		this.tabbable = tabbable;
		const control = this.control.value;
		if (!control) return;
		const primary = control instanceof Button ? control : control.primaryButton;
		primary.element.tabIndex = tabbable && primary.enabled ? 0 : -1;
		if (control instanceof ButtonWithDropdown) control.dropdownButton.element.tabIndex = tabbable && !primary.enabled && control.dropdownButton.enabled ? 0 : -1;
	}

	focus(): void {
		const control = this.control.value;
		if (control instanceof ButtonWithDropdown && !control.enabled) control.dropdownButton.focus();
		else control?.focus();
	}
}

export class ChangesActionsBarActionViewItem extends ActionViewItem {
	private readonly bar = this._register(new MutableDisposable<ChangesActionsBar>());
	private tabbable = false;

	constructor(action: IAction, options: ActionViewItemOptions, private readonly editor: IEditorPart,
		private readonly resolve: () => ChangesActionModel | undefined, private readonly menus: IContextMenuService,
		private readonly notifications: INotificationService) {
		super(action, options);
	}

	override render(container: HTMLElement): void {
		let current: ChangesActionModel | undefined;
		const bind = () => {
			const model = this.resolve();
			if (model === current && this.bar.value) return;
			current = model;
			this.bar.clear();
			container.hidden = !model;
			if (model) {
				this.bar.value = new ChangesActionsBar(container, model, this.menus, this.notifications);
				this.bar.value.setTabbable(this.tabbable);
			}
		};
		this._register(this.editor.onDidChangeEditors(bind));
		bind();
	}

	override setTabbable(value: boolean): void { this.tabbable = value; this.bar.value?.setTabbable(value); }
	override focus(): void { this.bar.value?.focus(); }
}
