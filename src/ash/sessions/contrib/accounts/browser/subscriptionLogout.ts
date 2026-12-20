import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import type { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IAccessibleViewService, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IAccountService, type Account, type AccountState } from '../../../../platform/accounts/common/accountService.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import type { ModelProviderCredentialStatus } from '../../../../platform/models/common/agentModels.js';
import { defaultCheckboxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { createWorkbenchFormDialog, FormDialogButton } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { ISessionPrimaryProviderServices, type SessionProviderServices } from '../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import { disconnectAccount, isSubscriptionConnection } from './accountConnections.js';

export const hasSubscriptionAccount = new RawContextKey<boolean>('sessions.hasSubscriptionAccount', false);
export const logOutCommandId = 'sessions.account.logOut';

interface LogoutTarget {
	readonly title: string;
	readonly account: Account | 'kimi-desktop';
}

function logoutTargets(state: AccountState, providers: readonly ModelProviderCredentialStatus[]): LogoutTarget[] {
	const targets: LogoutTarget[] = [];
	for (const provider of providers.filter(isSubscriptionConnection)) {
		const { displayName: title, connection } = provider;
		if (connection === 'kimi-desktop') {
			if (provider.configured && provider.ready && provider.selection?.type !== 'disconnected') {
				targets.push({ title, account: connection });
			}
			continue;
		}
		for (const account of state.accounts) {
			if (account.provider === connection && account.status === 'ready') targets.push({ title, account });
		}
	}
	return targets;
}

function sameAccount(left: LogoutTarget, right: LogoutTarget): boolean {
	const a = left.account;
	const b = right.account;
	if (a === 'kimi-desktop' || b === 'kimi-desktop') return a === b;
	return a.provider === b.provider && a.accountId === b.accountId;
}

/** The window account menu uses the primary host even when a remote chat is selected. */
export class SubscriptionLogout extends Disposable {
	private readonly available;
	private readonly active = this._register(new MutableDisposable<Dialog>());
	private targets: readonly LogoutTarget[] = [];
	private state: AccountState | undefined;
	private generation = 0;

	constructor(
		@IAccountService private readonly accounts: IAccountService,
		@ISessionPrimaryProviderServices private readonly primary: SessionProviderServices,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@ILayoutService private readonly layout: ILayoutService,
		@IAccessibleViewService private readonly accessibleView: IAccessibleViewService,
		@IHostService private readonly hostService: IHostService,
	) {
		super();
		this.available = hasSubscriptionAccount.bindTo(contextKeys);
		this._register(CommandsRegistry.register(logOutCommandId, () => this.show()));
		this._register(accounts.onDidChangeAccounts(state => void this.refresh(state)));
		this._register(primary.host.model.onDidChangeModels(event => {
			if (event.reason !== 'catalog' || event.scope?.connection === 'kimi-desktop') void this.refresh(this.state);
		}));
		const connection = primary.host.appServer.onConnectionState(state => {
			if (state === 'ready') void this.refresh();
			else {
				this.generation++;
				this.active.clear();
				this.state = undefined;
				this.update([]);
			}
		});
		this._register(toDisposable(() => connection.dispose()));
		void this.refresh();
	}

	private async refresh(state?: AccountState): Promise<void> {
		const generation = ++this.generation;
		this.state = state;
		try {
			const [current, providers] = await Promise.all([state ?? this.accounts.read(), this.primary.models.listModelProviders()]);
			if (this.isDisposed || generation !== this.generation) return;
			this.state = current;
			this.update(logoutTargets(current, providers));
		} catch {
			// A disconnected host still offers the other account menu actions.
			if (!this.isDisposed && generation === this.generation) this.update([]);
		}
	}

	private update(targets: readonly LogoutTarget[]): void {
		// Each successful logout can publish a new account list before the batch finishes.
		if (this.active.value && !this.active.value.formBusy && this.targets.some(previous => !targets.some(target => sameAccount(previous, target)))) {
			this.active.clear();
		}
		this.targets = targets;
		this.available.set(targets.length > 0);
	}

	private async show(): Promise<void> {
		const targets = this.targets;
		if (!targets.length || this.active.value) return;
		using store = new DisposableStore();
		const container = this.layout.activeContainer;
		const document = container.ownerDocument;
		const choices = h(document, 'fieldset', {}, h(document, 'legend', {}, localize('sessions.accountMenu.selectAccount', 'Select accounts to log out of')));
		const boxes = store.add(new DisposableMap<LogoutTarget, Checkbox>());
		for (const target of targets) {
			const { title, account } = target;
			const content = h(document, 'span', { className: 'account' }, h(document, 'span', {}, title));
			if (account !== 'kimi-desktop') {
				content.append(h(document, 'span', { className: 'identity' }, account.email || account.displayName || account.accountId));
			}
			boxes.set(target, new Checkbox(choices, { ...defaultCheckboxStyles, content, checked: targets.length === 1 }));
		}
		const error = h(document, 'div', { attributes: { role: 'alert' } });
		const form = h(document, 'form', { className: 'ash-subscription-logout' }, choices, error);
		const dialog = this.active.value = createWorkbenchFormDialog(container, localize('sessions.accountMenu.confirmLogOut', 'Log out?'), form, {
			primaryButton: localize('sessions.accountMenu.confirm', 'Log out'),
		}, this.hostService);
		store.add(this.contextKeys.createScoped(dialog.domNode)).createKey('sessionsActivityBarFocused', true);
		const hint = this.accessibleView.getOpenAriaHint(AccessibilityVerbositySettingId.SessionsActivityBar);
		if (hint) dialog.domNode.setAttribute('aria-description', hint);
		const submit = dialog.getButton(FormDialogButton.Submit);
		submit.presentation = 'danger';
		const selection = () => [...boxes].filter(([, box]) => box.checked).map(([target]) => target);
		submit.enabled = selection().length > 0;
		store.add(addDisposableListener(choices, 'change', () => {
			submit.enabled = selection().length > 0;
			error.textContent = '';
		}));
		store.add(addDisposableListener(form, 'submit', async event => {
			event.preventDefault();
			const selected = selection();
			if (!selected.length || dialog.formBusy) return;
			choices.disabled = dialog.formBusy = true;
			error.textContent = '';
			const failures: string[] = [];
			for (const target of selected) {
				if (dialog.isDisposed) return;
				try {
					await disconnectAccount(target.account, this.accounts, this.primary.models);
				} catch {
					failures.push(target.title);
					continue;
				}
				if (dialog.isDisposed) return;
				boxes.deleteAndDispose(target);
				this.update(this.targets.filter(current => !sameAccount(current, target)));
			}
			if (dialog.isDisposed) return;
			if (selected.length > failures.length) void this.refresh();
			if (!failures.length) {
				this.active.clear();
				return;
			}
			choices.disabled = dialog.formBusy = false;
			error.textContent = localize('sessions.account.disconnectFailed', 'Could not disconnect {0}. Try again.', [...new Set(failures)].join(', '));
			submit.focus();
		}));
		try {
			await dialog.show();
		} finally {
			if (this.active.value === dialog) this.active.clear();
		}
	}
}
