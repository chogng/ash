import type { Icon } from '../../../../../base/common/icon.js';
import type { IDisposable } from '../../../../../base/common/lifecycle.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import type { PluginAccount } from './pluginConnectors.js';

interface BuiltInPluginContribution {
	readonly id: string;
	readonly registryIds?: readonly string[];
	readonly icon: Icon;
	readonly skillSummaries?: ReadonlyMap<string, string>;
	readonly account?: {
		readonly id: string;
		readonly connectorId?: string;
		readonly mcpServerId?: string;
		readonly mcpHint?: string;
		bind(service: IInstantiationService, update: (account: PluginAccount) => void): IDisposable;
	};
}

/** Product integrations own their account bindings and any exact marketplace identity they replace. */
class BuiltInPluginRegistry {
	private readonly contributions = new Map<string, BuiltInPluginContribution>();

	public register(plugin: BuiltInPluginContribution): void {
		if (this.contributions.has(plugin.id) || plugin.registryIds?.some(id => this.forRegistryId(id))) {
			throw new Error(`Duplicate built-in plugin: ${plugin.id}`);
		}
		this.contributions.set(plugin.id, plugin);
	}

	public get all(): Iterable<BuiltInPluginContribution> { return this.contributions.values(); }
	public get(id: string): BuiltInPluginContribution | undefined { return this.contributions.get(id); }

	public forRegistryId(id: string): BuiltInPluginContribution | undefined {
		for (const plugin of this.all) {
			if (plugin.registryIds?.includes(id)) { return plugin; }
		}
		return undefined;
	}
}

export const builtInPluginRegistry = new BuiltInPluginRegistry();
