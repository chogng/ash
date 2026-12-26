import './media/sessionPortsView.css';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import type { ITableColumn, ITableRenderer } from '../../../../../base/browser/ui/table/table.js';
import { autorun } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { WorkbenchTable } from '../../../../../platform/list/browser/listService.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { ViewPane, type IViewPaneOptions } from '../../../../browser/parts/views/viewPane.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { type ISessionPortItem, ISessionPortsService, SESSION_DESKTOP_ENABLED_SETTING, supportsSessionDesktopPreview, OPEN_SANDBOX_DESKTOP_COMMAND_ID } from '../../../../services/sessions/common/sessionPorts.js';
import { OPEN_SESSION_DESKTOP_COMMAND_ID } from '../../common/sessionCommands.js';
import { SessionPortsCommandId } from '../../common/sessionPorts.js';

export class SessionPortsView extends ViewPane {
	private readonly table: WorkbenchTable<ISessionPortItem>;
	private readonly actions: HTMLElement;

	constructor(container: HTMLElement, options: IViewPaneOptions,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@ISessionPortsService service: ISessionPortsService,
		@ICommandService commands: ICommandService,
		@IContextMenuService menus: IContextMenuService,
	) {
		super(container, options);
		const document = container.ownerDocument;
		this.actions = document.createElement('div');
		this.actions.className = 'session-ports-actions';
		this.actions.setAttribute('role', 'group');
		this.actions.setAttribute('aria-label', localize('sessionPorts.label', 'Forwarded ports'));
		const message = document.createElement('div');
		message.className = 'session-ports-message';
		message.setAttribute('role', 'status');
		this.contentElement.append(this.actions, message);
		const button = (label: string, run: () => void) => {
			const action = this._register(new Button(this.actions, { label, presentation: 'quiet' }));
			this._register(action.onDidClick(run));
			return action;
		};
		const forward = button(localize('sessionPorts.forward', 'Forward a Port...'), () => commands.executeCommand(SessionPortsCommandId.Forward));
		const refresh = button(localize('sessionPorts.refresh', 'Refresh'), () => commands.executeCommand(SessionPortsCommandId.Refresh));
		const desktop = button(localize('sessionDesktopEditor.name', 'Desktop'), () => {
			if (contextKeys.getValue(IsSessionsWindowContext.key)) {
				void commands.executeCommand(OPEN_SESSION_DESKTOP_COMMAND_ID);
			} else {
				const session = service.currentSessionResource.get();
				if (session) void commands.executeCommand(OPEN_SANDBOX_DESKTOP_COMMAND_ID, session, service.current.get()?.id);
			}
		});
		const columns: ITableColumn<ISessionPortItem, string>[] = [
			{ label: localize('sessionPorts.port', 'Port'), weight: 1, minimumWidth: 64, templateId: 'text', project: row => String(row.port) },
			{ label: localize('sessionPorts.address', 'Forwarded Address'), weight: 4, templateId: 'text', project: row => row.url },
		];
		const renderer: ITableRenderer<string, HTMLElement> = {
			templateId: 'text', renderTemplate: cell => cell,
			renderElement(value, _index, cell) { cell.textContent = value; cell.title = value; },
			disposeTemplate() { },
		};
		this.table = this._register(new WorkbenchTable<ISessionPortItem>('Session Ports', this.contentElement,
			{ headerRowHeight: 24, getHeight: () => 24 }, columns, [renderer], {
				configurationService, openOnSingleClick: false,
				ariaLabel: localize('sessionPorts.label', 'Forwarded ports'),
				identityProvider: { getId: row => row.portsId + ':' + row.port },
				accessibilityProvider: { getAriaLabel: row => row.port + ', ' + row.url },
			}, contextKeys));
		this._register(this.table.onDidOpen(({ element }) => commands.executeCommand(SessionPortsCommandId.OpenInBrowser, element)));
		this._register(this.table.onContextMenu(({ element, browserEvent }) => {
			browserEvent.preventDefault();
			const action = (id: string, label: string) => ({ id, label, tooltip: label, enabled: true, run: () => commands.executeCommand(id, element) });
			menus.showContextMenu({
				getAnchor: () => ({ x: browserEvent.clientX, y: browserEvent.clientY }),
				getActions: () => [
					action(SessionPortsCommandId.OpenInBrowser, localize('sessionPorts.openInBrowser', 'Open in Browser')),
					action(SessionPortsCommandId.CopyAddress, localize('sessionPorts.copyAddress', 'Copy Forwarded Address')),
					action(SessionPortsCommandId.StopForwarding, localize('sessionPorts.stopForwarding', 'Stop Forwarding Port')),
				],
			});
		}));
		const enabled = observableConfigValue(SESSION_DESKTOP_ENABLED_SETTING, false, configurationService);
		this._register(autorun(reader => {
			const ports = service.current.read(reader);
			const state = ports?.state.read(reader);
			const busy = ports?.busy.read(reader);
			forward.enabled = !!ports && !busy && state?.kind !== 'unavailable';
			refresh.enabled = !!ports && !busy;
			desktop.hidden = !enabled.read(reader) || !supportsSessionDesktopPreview(ports, reader);
			const rows = state?.kind === 'loaded' ? state.ports : [];
			this.table.domNode.hidden = !rows.length;
			this.table.splice(0, this.table.length, rows);
			message.hidden = !!rows.length;
			message.textContent = rows.length ? '' : state?.kind === 'loading' ? localize('sessionPorts.loading', 'Loading forwarded ports...')
				: state?.kind === 'error' ? localize('sessionPorts.error', 'Could not load forwarded ports. Try refreshing.')
				: state?.kind === 'loaded' ? localize('sessionPorts.empty', 'No forwarded ports.')
				: localize('sessionPorts.unavailable', 'Port forwarding is unavailable for this session.');
		}));
	}

	protected override layoutBody(height: number, width: number): void {
		this.table.layout(Math.max(0, height - this.actions.offsetHeight), width);
	}

	override focus(): void {
		if (this.table.length) this.table.domFocus();
		else this.actions.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
	}

	focusPort(id: string, port: number): void {
		for (let i = 0; i < this.table.length; i++) {
			const row = this.table.row(i);
			if (row.portsId === id && row.port === port) {
				this.table.setFocus([i]);
				this.table.setSelection([i]);
				this.table.domFocus();
				return;
			}
		}
	}
}
