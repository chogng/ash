import { CancellationError } from '../../../../../base/common/errors.js';
import type { JsonValue } from '../../../../../base/common/jsonValue.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IConnectorService, type ConnectorChatRequest, type ConnectorView } from '../../../../../platform/connectors/common/connectorService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { localize } from '../../../../../nls.js';
import type { IChatSessionConnection } from '../../common/chatSessionsService.js';
import { authorizeConnector } from '../../../extensions/browser/extensionsActions.js';

interface Authorization {
	readonly connector: ConnectorView;
	readonly scope: string;
	readonly controller: AbortController;
}

/** A chat provider may only use a connector from its own package. */
export class ChatSessionConnection extends Disposable implements IChatSessionConnection {
	private readonly current = observableValue<Authorization | undefined>(this, undefined);
	readonly scope = this.current.map(value => value?.scope);
	private readonly lifetime = new AbortController();
	private pending?: Promise<boolean>;
	private refreshing?: Promise<void>;

	constructor(
		readonly id: string,
		private readonly connectorId: string,
		private readonly packageDigest: string,
		private readonly expectedDeclaration: string | undefined,
		@IConnectorService private readonly connectors: IConnectorService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		this._register(toDisposable(() => {
			this.lifetime.abort();
			this.current.get()?.controller.abort();
		}));
		this._register(connectors.onDidChange(() => { void this.refresh(); }));
		void this.refresh();
	}

	private refresh(): Promise<void> {
		const read = this.connectors.list().catch(() => undefined);
		const update: Promise<void> = read.then(catalog => {
			// A notification may supersede the read started by connect(). Wait for the newest result.
			if (this.isDisposed) return;
			if (this.refreshing !== update) return this.refreshing;
			this.apply(catalog?.connectors.find(candidate => this.matches(candidate)));
		});
		this.refreshing = update;
		return update;
	}

	private matches(candidate: ConnectorView): boolean {
		return candidate.id === this.connectorId
			&& (this.expectedDeclaration === undefined || candidate.mcpDeclarationId === this.expectedDeclaration);
	}

	private apply(connector: ConnectorView | undefined): void {
		const previous = this.current.get();
		if (connector?.enabled && connector.state.status === 'connected') {
			if (previous?.connector.state.status === 'connected'
				&& previous.connector.state.account.id === connector.state.account.id
				&& previous.connector.connectionGeneration === connector.connectionGeneration
				&& previous.connector.mcpServerId === connector.mcpServerId) return;
			previous?.controller.abort();
			this.current.set({ connector, scope: generateUuid(), controller: new AbortController() }, undefined);
		} else {
			previous?.controller.abort();
			this.current.set(undefined, undefined);
		}
	}

	connect(): Promise<boolean> {
		return this.pending ??= this.authorize().finally(() => { this.pending = undefined; });
	}

	private async authorize(): Promise<boolean> {
		const catalog = await this.connectors.list();
		const signal = this.lifetime.signal;
		if (signal.aborted) return false;
		const connector = catalog.connectors.find(entry => this.matches(entry));
		if (!connector) return false;
		if (connector.state.status === 'connected') {
			if (!connector.enabled) {
				const result = await this.dialogs.confirm({
					title: connector.displayName,
					message: localize('chat.sessions.reconnect', 'Reconnect {0} to use this chat?', connector.displayName),
					primaryButton: localize('chat.sessions.connect', 'Connect'),
				});
				if (!result.confirmed || signal.aborted) return false;
				await this.connectors.setEnabled(connector, catalog.generation, true);
			}
		} else if (!await authorizeConnector(this.connectors, this.dialogs, this.connectorId, signal)) {
			return false;
		}
		await this.refresh();
		return !signal.aborted && !!this.current.get();
	}

	bind(request: ConnectorChatRequest, caller: AbortSignal) {
		const authorization = this.current.get();
		if (this.isDisposed || !authorization) throw new CancellationError();
		const signal = AbortSignal.any([caller, authorization.controller.signal]);
		return {
			id: this.id, scope: authorization.scope, signal,
			execute: async (): Promise<JsonValue> => {
				signal.throwIfAborted();
				const result = await this.connectors.requestChatSession({ connector: authorization.connector }, this.packageDigest, request, signal);
				signal.throwIfAborted();
				return result;
			},
		};
	}
}
