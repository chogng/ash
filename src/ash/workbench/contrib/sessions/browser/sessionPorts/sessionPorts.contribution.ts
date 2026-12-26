/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './sessionDesktop.contribution.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { type IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { ViewContainerLocation, ViewsRegistry, type WorkbenchViewRegistry } from '../../../../common/views.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { SessionsCategories } from '../../common/categories.js';
import { type ISessionPortItem, ISessionPortsService, type SessionPortsState } from '../../../../services/sessions/common/sessionPorts.js';
import { parseSessionPort, SESSION_PORTS_VIEW_ID, SessionHasPortsContext, SessionPortsAvailable, SessionPortsCommandId, SessionPortsStateContext, SessionPortsViewState } from '../../common/sessionPorts.js';
import { SessionPortsView } from './sessionPortsView.js';

export function registerSessionPortsView(registry: WorkbenchViewRegistry = ViewsRegistry): void {
	const main = registry !== ViewsRegistry;
	const id = main ? 'workbench.sessions.panel.portsContainer' : 'workbench.panel.sessionPortsContainer';
	const title = main ? localize('sessionPorts.containerTitle', 'Ports') : localize('editorSessionPorts.containerTitle', 'Agent Ports');
	registry.registerStaticViewContainer({
		id, title, location: ViewContainerLocation.Panel, icon: Lxicon.plug,
		order: main ? 4 : 6, hideIfEmpty: true, mergeViewWithContainerWhenSingleView: true
	});
	registry.registerStaticViews(id, [{
		id: SESSION_PORTS_VIEW_ID, title, ctorDescriptor: new SyncDescriptor(SessionPortsView),
		when: SessionPortsAvailable, canToggleVisibility: false, canMoveView: !main
	}]);
}

function toViewState(state: SessionPortsState): SessionPortsViewState {
	switch (state.kind) {
		case 'loading': return SessionPortsViewState.Loading;
		case 'loaded': return state.ports.length ? SessionPortsViewState.Loaded : SessionPortsViewState.Empty;
		case 'unavailable': return SessionPortsViewState.Unavailable;
		case 'error': return SessionPortsViewState.Error;
	}
}

/**
 * Tells the Ports view whether the current session has ports, and their state. This also creates the ports
 * service at startup, so it reads the ports when a session opens even if the view is never shown.
 */
class SessionPortsContextKeysContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.sessionPortsContextKeys';

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@ISessionPortsService portsService: ISessionPortsService,
	) {
		super();
		const hasPorts = SessionHasPortsContext.bindTo(contextKeyService);
		const portsState = SessionPortsStateContext.bindTo(contextKeyService);
		this._register(autorun(reader => {
			const ports = portsService.current.read(reader);
			hasPorts.set(!!ports);
			if (ports) {
				portsState.set(toViewState(ports.state.read(reader)));
			} else {
				portsState.reset();
			}
		}));
	}
}

registerWorkbenchContribution2(SessionPortsContextKeysContribution.ID, SessionPortsContextKeysContribution, WorkbenchPhase.AfterRestored);

/** Resolves a row command's argument to a listed port of the current session, so other callers can't pass an arbitrary address. */
function resolvePortItem(portsService: ISessionPortsService, arg: unknown): ISessionPortItem | undefined {
	if (typeof arg !== 'object' || arg === null) {
		return undefined;
	}
	const { portsId, port } = arg as Partial<ISessionPortItem>;
	const ports = portsService.current.get();
	if (typeof portsId !== 'string' || typeof port !== 'number' || ports?.id !== portsId) {
		return undefined;
	}
	const state = ports.state.get();
	return state.kind === 'loaded' ? state.ports.find(item => item.port === port) : undefined;
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SessionPortsCommandId.Forward,
			title: localize2('sessionPorts.forward', "Forward a Port..."),
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: SessionPortsAvailable,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const viewsService = accessor.get(IViewsService);
		const notificationService = accessor.get(INotificationService);
		// The port is forwarded on the machine of the session the command started in.
		const portsService = accessor.get(ISessionPortsService);
		const ports = portsService.current.get();
		if (!ports) {
			return;
		}
		const value = await quickInputService.input({
			title: localize('sessionPorts.forward.inputTitle', "Forward a Port"),
			placeHolder: localize('sessionPorts.forward.placeholder', "Port number, such as 3000"),
			validateInput: async input => !input.trim() || parseSessionPort(input) !== undefined ? undefined : localize('sessionPorts.forward.invalid', "Enter a port number between 1 and 65535."),
		});
		const port = value === undefined ? undefined : parseSessionPort(value);
		if (port === undefined) {
			return;
		}
		const result = await ports.forwardPort(port);
		switch (result.kind) {
			case 'done': {
				if (portsService.current.get() !== ports) return;
				const view = await viewsService.openView<SessionPortsView>(SESSION_PORTS_VIEW_ID, true);
				view?.focusPort(result.value.portsId, result.value.port);
				status(localize('sessionPorts.forwarded', "Forwarded port {0}.", result.value.port));
				break;
			}
			case 'uncertain':
				// The ports are read again after an uncertain forward; the view shows whether it applied.
				await viewsService.openView(SESSION_PORTS_VIEW_ID, true);
				notificationService.warn(localize('sessionPorts.forwardUncertain', "Couldn't confirm that port {0} was forwarded.", port));
				break;
			case 'unavailable':
				notificationService.info(localize('sessionPorts.forwardUnavailable', "Port forwarding isn't available for this session."));
				break;
			case 'failed':
				notificationService.error(localize('sessionPorts.forwardFailed', "Couldn't forward port {0}.", port));
				break;
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SessionPortsCommandId.Refresh,
			title: localize2('sessionPorts.refresh', "Refresh"),
			f1: false,
		});
	}

	run(accessor: ServicesAccessor): void {
		accessor.get(ISessionPortsService).current.get()?.refresh();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SessionPortsCommandId.OpenInBrowser,
			title: localize2('sessionPorts.openInBrowser', "Open in Browser"),
			f1: false,
		});
	}

	async run(accessor: ServicesAccessor, arg: unknown): Promise<void> {
		const openerService = accessor.get(IOpenerService);
		const item = resolvePortItem(accessor.get(ISessionPortsService), arg);
		if (!item || !/^https?:\/\//i.test(item.url)) {
			return;
		}
		// Like the Ports view of a remote window, open the address in the browser rather than an editor.
		await openerService.open(URI.parse(item.url), { openExternal: true, allowContributedOpeners: false });
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SessionPortsCommandId.CopyAddress,
			title: localize2('sessionPorts.copyAddress', "Copy Forwarded Address"),
			f1: false,
		});
	}

	async run(accessor: ServicesAccessor, arg: unknown): Promise<void> {
		const clipboardService = accessor.get(IClipboardService);
		const item = resolvePortItem(accessor.get(ISessionPortsService), arg);
		if (item) {
			await clipboardService.writeText(item.url);
			status(localize('sessionPorts.copied', "Copied the forwarded address of port {0}.", item.port));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SessionPortsCommandId.StopForwarding,
			title: localize2('sessionPorts.stopForwarding', "Stop Forwarding Port"),
			f1: false,
		});
	}

	async run(accessor: ServicesAccessor, arg: unknown): Promise<void> {
		const portsService = accessor.get(ISessionPortsService);
		const notificationService = accessor.get(INotificationService);
		const item = resolvePortItem(portsService, arg);
		const ports = portsService.current.get();
		if (!item || !ports) {
			return;
		}
		const result = await ports.stopForwardingPort(item.port);
		switch (result.kind) {
			case 'done':
				status(localize('sessionPorts.stopped', "Stopped forwarding port {0}.", item.port));
				break;
			case 'uncertain':
				notificationService.warn(localize('sessionPorts.stopUncertain', "Couldn't confirm that port {0} stopped forwarding.", item.port));
				break;
			case 'failed':
				notificationService.error(localize('sessionPorts.stopFailed', "Couldn't stop forwarding port {0}.", item.port));
				break;
			// The ports are read again after 'unavailable', and the view then says why.
		}
	}
});
