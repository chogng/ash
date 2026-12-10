import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { Button, type IButtonOptions } from '../../../../../base/browser/ui/button/button.js';
import {
	ViewPane,
	type IViewPaneOptions,
} from '../../../../browser/parts/views/viewPane.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IsNativeContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { AppServerAvailableContext, OpenFolderWorkspaceSupportContext, BrowserLocalFolderSupportContext } from '../../../../common/contextkeys.js';
import { h } from '../../../../../base/browser/dom.js';
import { localize } from '../../../../../nls.js';
import { ConnectToRemoteCommandId } from '../../../remote/browser/remoteActions.js';
import { RemoteConnectionsAvailableContext } from '../../../remote/browser/remoteContextKeys.js';

const cloneRepositoryCommandId = 'git.clone';
const cloneRepositoryWhen = ContextKeyExpr.and(IsNativeContext.isEqualTo(true), AppServerAvailableContext.isEqualTo(true));
const remoteConnectionWhen = RemoteConnectionsAvailableContext.isEqualTo(true);

/**
 * Files pane shown when the current Workbench has no workspace folders.
 *
 * Folder selection remains a host capability; this view delegates through
 * `IFileDialogService` and never accesses the native filesystem directly.
 */
export class EmptyView extends ViewPane {
	static readonly ID = 'ash.emptyExplorer';

	private readonly openButton: Button;
	private readonly statusElement: HTMLParagraphElement;

	constructor(
		container: HTMLElement,
		options: IViewPaneOptions,
		@IFileDialogService private readonly fileDialogs: IFileDialogService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@ICommandService private readonly commands: ICommandService,
	) {
		super(container, options);
		this.contentElement.classList.add('ash-empty-explorer');

		const actions = h(container.ownerDocument, 'div');
		actions.className = 'ash-empty-explorer-actions';
		const openFolderLabel = localize({ bundle: 'ash', key: 'files.emptyExplorer.openFolder' }, 'Open Folder');
		const openFolderDescription = localize({ bundle: 'ash', key: 'files.emptyExplorer.message' }, 'Open a folder to explore its files.');
		const open = this.addAction(actions, 'open-folder', openFolderDescription, {
			label: openFolderLabel,
			enabled: this.canOpenFolder,
			title: this.canOpenFolder
				? openFolderLabel
				: localize({ bundle: 'ash', key: 'files.emptyExplorer.openFolderUnavailable' }, 'Opening folders is unavailable in this host'),
			onClick: () => {
				void this.openFolder();
			},
		});
		this.openButton = open.button;
		this.openButton.toggleClassName('ash-empty-explorer-open-folder', true);
		const cloneLabel = localize({ bundle: 'ash', key: 'files.emptyExplorer.cloneRepository' }, 'Clone Repository');
		const cloneUnavailable = localize({ bundle: 'ash', key: 'files.emptyExplorer.cloneUnavailable' }, 'Git cloning is unavailable');
		const clone = this.addCommandButton(actions, cloneRepositoryCommandId, cloneLabel,
			localize({ bundle: 'ash', key: 'files.emptyExplorer.cloneDescription' }, 'Create a local copy of a Git repository.'));
		const remote = this.addCommandButton(actions, ConnectToRemoteCommandId,
			localize({ bundle: 'ash', key: 'files.emptyExplorer.connectToSshHost' }, 'Connect to SSH Host'),
			localize({ bundle: 'ash', key: 'files.emptyExplorer.sshDescription' }, 'Open a workspace on a saved SSH host.'));
		this.statusElement = h(container.ownerDocument, 'p');
		this.statusElement.className = 'ash-empty-explorer-status';
		this.statusElement.setAttribute('role', 'status');
		this.statusElement.setAttribute('aria-live', 'polite');
		this.contentElement.append(actions, this.statusElement);

		const refreshActions = () => {
			clone.group.hidden = !this.contexts.contextMatchesRules(cloneRepositoryWhen);
			clone.button.enabled = CommandsRegistry.hasCommand(cloneRepositoryCommandId);
			clone.button.setTitle(clone.button.enabled ? cloneLabel : cloneUnavailable);
			remote.group.hidden = !this.contexts.contextMatchesRules(remoteConnectionWhen);
		};
		const actionContextKeys = new Set([IsNativeContext.key, AppServerAvailableContext.key, RemoteConnectionsAvailableContext.key]);
		this._register(this.contexts.onDidChangeContext(event => {
			if (event.affectsSome(actionContextKeys)) refreshActions();
		}));
		this._register(CommandsRegistry.onDidChangeCommands(refreshActions));
		refreshActions();
	}

	private addAction(container: HTMLElement, id: string, description: string, options: IButtonOptions): { group: HTMLElement; button: Button; } {
		const group = h(container.ownerDocument, 'div');
		group.className = 'ash-empty-explorer-action';
		const message = h(container.ownerDocument, 'p');
		message.className = 'ash-empty-explorer-message';
		message.id = `${this.contentElement.id}-${id}-description`;
		message.textContent = description;
		group.append(message);
		const button = this._register(new Button(group, { ...defaultButtonStyles, presentation: 'primary', ...options }));
		button.element.setAttribute('aria-describedby', message.id);
		container.append(group);
		return { group, button };
	}

	private addCommandButton(container: HTMLElement, commandId: string, label: string, description: string): { group: HTMLElement; button: Button; } {
		const action = this.addAction(container, commandId, description, { label, title: label });
		this._register(action.button.onDidClick(() => {
			void this.runAction(action.button, () => this.commands.executeCommand(commandId),
				localize({ bundle: 'ash', key: 'files.emptyExplorer.actionFailed' }, 'Could not run “{0}”.', label));
		}));
		return action;
	}

	private get canOpenFolder(): boolean {
		return this.contexts.contextMatchesRules(ContextKeyExpr.or(OpenFolderWorkspaceSupportContext.isEqualTo(true), BrowserLocalFolderSupportContext.isEqualTo(true)));
	}

	private async openFolder(): Promise<void> {
		if (!this.canOpenFolder) return;
		await this.runAction(this.openButton, () => this.fileDialogs.pickFolderAndOpen(),
			localize({ bundle: 'ash', key: 'files.emptyExplorer.openFolderFailed' }, 'Unable to open a folder.'));
	}

	private async runAction(button: Button, run: () => Promise<unknown>, fallback: string): Promise<void> {
		if (button.element.getAttribute('aria-disabled') === 'true') return;
		// Pickers restore focus to their invoking button when dismissed.
		button.element.setAttribute('aria-disabled', 'true');
		this.statusElement.textContent = '';
		try {
			await run();
		} catch (error) {
			if (this.isDisposed) return;
			this.statusElement.textContent = error instanceof Error
				? error.message
				: fallback;
		} finally {
			if (!this.isDisposed) {
				button.element.removeAttribute('aria-disabled');
			}
		}
	}
}
