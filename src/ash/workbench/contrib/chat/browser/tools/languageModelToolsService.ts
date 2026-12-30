import type { ToolProductProfile } from '../../../../../platform/agentHost/common/agentToolCatalogApi.js';
import type { ChatToolSource } from '../../../../../platform/agentHost/common/agent.js';
import { IAgentToolCatalogApi } from '../../../../../platform/agentHost/common/agentToolCatalogApi.js';
import { IAppServerApi } from '../../../../../platform/agentHost/common/appServerApi.js';
import { canceled, isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { derived, observableValue } from '../../../../../base/common/observable.js';
import { isToolSet, type ILanguageModelToolCatalog, type ILanguageModelToolsService, type IToolData, type IToolSet } from '../../common/tools/languageModelToolsService.js';
import type { StartTurnOptions } from '../../../../services/chat/common/chatService.js';

interface Catalog {
	readonly profiles: readonly ToolProductProfile[];
	readonly tools: readonly IToolData[];
	readonly sets: readonly IToolSet[];
	/** Derived query indexes point to the objects above and are replaced with that snapshot. */
	readonly names: ReadonlyMap<IToolData | IToolSet, string>;
	readonly references: ReadonlyMap<string, IToolData | IToolSet>;
}

const emptyCatalog: Catalog = Object.freeze({ profiles: Object.freeze([]), tools: Object.freeze([]), sets: Object.freeze([]), names: new Map(), references: new Map() });

/** Builds the window view of the domain catalog; the backend remains the only tool registry. */
class ToolCatalogView extends Disposable implements ILanguageModelToolCatalog {
	private readonly catalog = observableValue<Catalog>(this, emptyCatalog);
	readonly profiles = derived(reader => this.catalog.read(reader).profiles);
	readonly toolSets = derived<Iterable<IToolSet>>(reader => this.catalog.read(reader).sets);
	private pending: Promise<void> | undefined;
	private readAgain = false;
	private requested = false;
	private readonly didChangeTools = this._register(new Emitter<void>());
	readonly onDidChangeTools = this.didChangeTools.event;
	private epoch = 0;
	private disposed = false;

	constructor(
		protected readonly api: IAgentToolCatalogApi,
		protected readonly appServer: IAppServerApi,
		private readonly sessionId?: string,
		private readonly toolScope?: StartTurnOptions['toolScope'],
	) {
		super();
		const connectionState = appServer.onConnectionState(state => {
			if (state !== 'ready') this.clear();
			else if (this.requested) this.refreshInBackground();
		});
		this._register(toDisposable(() => connectionState.dispose()));
		this._register(toDisposable(() => { this.disposed = true; this.clear(); }));
		this._register(api.onDidChangeTools(sessionId => {
			if (sessionId !== undefined && sessionId !== this.sessionId) return;
			// Collapse invalidations during a read into one further read before publishing.
			this.readAgain = true;
			if (this.requested) this.refreshInBackground();
		}));
	}

	get isAvailable(): boolean { return this.api.isAvailable; }

	refresh(): Promise<void> {
		if (this.disposed) return Promise.reject(canceled());
		this.requested = true;
		if (this.pending) return this.pending;
		const epoch = this.epoch;
		const generation = this.appServer.connectionGeneration;
		const pending = (async () => {
			let result;
			do {
				this.readAgain = false;
				result = await this.api.read(this.sessionId, this.toolScope);
				if (this.disposed || epoch !== this.epoch || generation !== this.appServer.connectionGeneration) throw canceled();
			} while (this.readAgain);
			const allowed = this.toolScope?.allowed && new Set(this.toolScope.allowed);
			const disabled = new Set(this.toolScope?.disabled);
			const visible = result.tools.filter(tool => (!allowed || allowed.has(tool.name)) && !disabled.has(tool.name));
			const tools: readonly IToolData[] = Object.freeze(visible.map(tool => Object.freeze({
				id: tool.name,
				category: tool.category ?? undefined,
				toolReferenceName: tool.name,
				displayName: tool.name,
				modelDescription: tool.description,
				canBeReferencedInPrompt: tool.exposure === 'direct' || tool.exposure === 'deferred',
				source: tool.source,
				sourceDetails: Object.freeze(tool.sourceChain.map(sourceDetail)),
				exposure: tool.exposure,
				authority: tool.authority,
			})));
			const byId = new Map(tools.map(tool => [tool.id, tool]));
			const sourceGroups = result.sourceGroups.map(set => {
				const members = Object.freeze(set.tools.map(id => byId.get(id)).filter((tool): tool is IToolData => tool !== undefined && tool.exposure !== 'hidden'));
				return Object.freeze({
					kind: 'source' as const, id: set.id, source: set.source, sourceId: set.sourceId,
					// An empty source has a reserved segment; actual '@' IDs are encoded as '%40'.
					referenceName: `${set.source}/${set.sourceId ? encodeURIComponent(set.sourceId) : '@'}`,
					getTools: () => members,
				});
			});
			const namedSets: IToolSet[] = result.toolSets.map(set => {
				const members = Object.freeze(set.tools.map(id => byId.get(id)).filter((tool): tool is IToolData => tool !== undefined && tool.exposure !== 'hidden'));
				return Object.freeze({ kind: 'capability' as const, id: set.id, referenceName: set.id, source: 'host' as const, sourceId: 'product', getTools: () => members });
			});
			const sets = Object.freeze([...sourceGroups, ...namedSets]);
			const externalGroups = new Map<IToolData, IToolSet>();
			const references = new Map<string, IToolData | IToolSet>();
			for (const set of sourceGroups) {
				for (const tool of set.getTools()) {
					if (!tool.canBeReferencedInPrompt) continue;
					references.set(`${set.referenceName}/${tool.toolReferenceName}`, tool);
					if (tool.source === 'mcp' || tool.source === 'extension') externalGroups.set(tool, set);
				}
			}
			const names = new Map<IToolData | IToolSet, string>();
			for (const tool of tools) {
				if (!tool.canBeReferencedInPrompt) continue;
				const group = externalGroups.get(tool);
				const name = group ? `${group.referenceName}/${tool.toolReferenceName}` : tool.toolReferenceName;
				names.set(tool, name);
				references.set(name, tool);
				references.set(tool.id, tool);
			}
			for (const set of sets) {
				if (![...set.getTools()].some(tool => tool.canBeReferencedInPrompt)) continue;
				const name = set.source === 'mcp' ? `${set.referenceName}/*` : set.referenceName;
				names.set(set, name);
				references.set(name, set);
			}
			this.catalog.set({ profiles: Object.freeze(result.profiles.map(profile => Object.freeze({ ...profile, sets: Object.freeze([...profile.sets]) }))), tools, sets, names, references });
			this.didChangeTools.fire();
		})().finally(() => {
			if (this.pending === pending) this.pending = undefined;
		});
		this.pending = pending;
		return pending;
	}

	private refreshInBackground(): void {
		if (this.pending) return;
		void this.refresh().catch(error => { if (!isCancellationError(error)) onUnexpectedError(error); });
	}

	getAllToolsIncludingDisabled(): Iterable<IToolData> { return this.catalog.get().tools; }

	getFullReferenceNames(): Iterable<string> { return this.catalog.get().names.values(); }

	getFullReferenceName(tool: IToolData | IToolSet, toolSet?: IToolSet): string {
		if (isToolSet(tool)) return tool.source === 'mcp' ? `${tool.referenceName}/*` : tool.referenceName;
		if (toolSet) return `${toolSet.referenceName}/${tool.toolReferenceName}`;
		const catalog = this.catalog.get();
		// Another consumer can refresh while a picker still holds its immutable item.
		const current = catalog.references.get(tool.id);
		return catalog.names.get(tool) ?? (current ? catalog.names.get(current) : undefined) ?? tool.toolReferenceName;
	}

	getToolByFullReferenceName(name: string): IToolData | IToolSet | undefined {
		return this.catalog.get().references.get(name);
	}

	private clear(): void {
		this.epoch++;
		this.pending = undefined;
		const changed = this.catalog.get() !== emptyCatalog;
		this.catalog.set(emptyCatalog);
		if (changed && !this.disposed) this.didChangeTools.fire();
	}
}

export class LanguageModelToolsService extends ToolCatalogView implements ILanguageModelToolsService {
	declare readonly _serviceBrand: undefined;
	constructor(
		@IAgentToolCatalogApi api: IAgentToolCatalogApi,
		@IAppServerApi appServer: IAppServerApi,
	) {
		super(api, appServer);
	}

	createSessionCatalog(sessionId: string | undefined, toolScope?: StartTurnOptions['toolScope']): ILanguageModelToolCatalog {
		return new ToolCatalogView(this.api, this.appServer, sessionId, toolScope ?? {});
	}
}

function sourceDetail(source: ChatToolSource): string {
	switch (source.type) {
		case 'product': return source.component;
		case 'plugin': return `${source.pluginId}@${source.version}`;
		case 'mcp': return source.serverId;
		case 'dynamic': return source.name;
		case 'extension': return source.id;
		case 'system': return source.id;
	}
}
