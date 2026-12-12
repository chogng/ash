import { getErrorMessage } from '../../../../base/common/errors.js';
import type { ExtensionsBuiltInProvider, ExtensionsBuiltInProviders, ExtensionsInstalledPackage, ExtensionsPackageDetails } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { PluginPackageView } from '../../../../platform/extensionManagement/common/pluginManagementService.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { ExtensionsInputSource, ExtensionsInput } from '../common/extensionsInput.js';
import type { BuiltInAgentPlugin } from './agentPluginEditor/agentPluginItems.js';
import type { ExtensionDetailContext, ExtensionDetailSection, ExtensionDetailTab, ExtensionOverviewWidget } from './extensionDetails.js';

/** Resolved once per input. Features use the same installed version, policy and provider revision as the header. */
export type ExtensionPackage =
	| {
		readonly source: ExtensionsInputSource.BuiltIn; readonly plugin?: BuiltInAgentPlugin; readonly enabled: boolean;
		readonly backend?: { readonly provider: ExtensionsBuiltInProvider; readonly catalog: ExtensionsBuiltInProviders; };
		readonly capabilities: readonly string[];
	}
	| { readonly source: ExtensionsInputSource.Local; readonly plugin: PluginPackageView; }
	| { readonly source: ExtensionsInputSource.Registry; readonly installation?: ExtensionsInstalledPackage; readonly details?: ExtensionsPackageDetails; readonly enabled: boolean; };

export type ExtensionFeatureContext = Pick<ExtensionDetailContext, 'isCurrent' | 'open' | 'refresh' | 'signal' | 'target' | 'sessionId'>;

export interface ExtensionFeature {
	readonly tab?: Omit<ExtensionDetailTab, 'id'>;
	readonly overview?: ExtensionOverviewWidget;
	readonly section?: ExtensionDetailSection;
}

interface ExtensionFeatureDescriptor {
	readonly id: string;
	resolve(pkg: ExtensionPackage, input: ExtensionsInput, context: ExtensionFeatureContext, service: IInstantiationService): ExtensionFeature | undefined | Promise<ExtensionFeature | undefined>;
}

/** Startup registration order determines tab order, independently of asynchronous reads. */
class ExtensionFeaturesRegistry {
	private readonly features = new Map<string, ExtensionFeatureDescriptor>();

	public register(feature: ExtensionFeatureDescriptor): void {
		if (!feature.id || feature.id === 'overview' || this.features.has(feature.id)) {
			throw new Error(`Invalid or duplicate extension feature: ${feature.id}`);
		}
		this.features.set(feature.id, feature);
	}

	public async resolve(pkg: ExtensionPackage, input: ExtensionsInput, context: ExtensionDetailContext, service: IInstantiationService, sections: readonly ExtensionDetailSection[] = []): Promise<void> {
		const settled = await Promise.allSettled([...this.features.values()].map(async feature => ({
			id: feature.id, content: await feature.resolve(pkg, input, context, service),
		})));
		if (!context.isCurrent()) { return; }

		// An unavailable optional feature must leave the other features and package actions usable.
		const results = settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
		const errors = settled.flatMap(result => result.status === 'rejected' ? [getErrorMessage(result.reason)] : []);
		if (errors.length) { context.showStatus(errors.join(' · ')); }
		context.update({
			tabs: results.flatMap(({ id, content }) => content?.tab ? [{ id, ...content.tab }] : []),
			overviewWidgets: results.flatMap(({ content }) => content?.overview ? [content.overview] : []),
			sections: [...sections, ...results.flatMap(({ content }) => content?.section ? [content.section] : [])],
		});
	}
}

export const extensionFeaturesRegistry = new ExtensionFeaturesRegistry();
