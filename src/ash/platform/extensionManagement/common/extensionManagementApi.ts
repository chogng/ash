import type { ExtensionsAcquireCapabilityParams, ExtensionsAcquiredCapabilityDto, ExtensionsArtifactHandleDto, ExtensionsDownloadParams, ExtensionsGetParams, ExtensionsIconParams, ExtensionsInstallParams, ExtensionsInstalledPackageDto, ExtensionsListInstalledResult, ExtensionsOpenResourceParams, ExtensionsPackageDetailsDto, ExtensionsReleaseCapabilityParams, ExtensionsResourceContentDto, ExtensionsSearchParams, ExtensionsSearchResult, ExtensionsUninstallParams, ExtensionsUpdateParams } from '../../../../../.build/protocol/typescript/index.js';

/** Transport API mirroring the generic App Server Extensions contract. */
export interface IExtensionManagementApi {
	updates(): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsUpdatesResult>;
	setUpdatePolicy(params: import('../../../../../.build/protocol/typescript/index.js').ExtensionsSetUpdatePolicyParams): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsUpdatesResult>;
	checkForUpdates(): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsUpdatesResult>;
	recommendationEnvironment(): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsRecommendationEnvironmentResult>;
	searchPage(params: import('../../../../../.build/protocol/typescript/index.js').ExtensionsSearchPageParams): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsSearchPageResult>;
	builtInProviders(): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsBuiltInProvidersResult>;
	toolDetails(params: import('../../../../../.build/protocol/typescript/index.js').ExtensionsToolDetailsParams): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsToolDetailsResult>;
	setToolPermission(params: import('../../../../../.build/protocol/typescript/index.js').ExtensionsSetToolPermissionParams): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsBuiltInProvidersResult>;
	setBuiltInProviderEnablement(params: import('../../../../../.build/protocol/typescript/index.js').ExtensionsBuiltInProviderEnablementParams): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsBuiltInProvidersResult>;
	sources(): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsSourcesResult>;
	addSource(params: import('../../../../../.build/protocol/typescript/index.js').ExtensionsAddSourceParams): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsSourcesResult>;
	setSourceEnabled(params: import('../../../../../.build/protocol/typescript/index.js').ExtensionsSetSourceEnabledParams): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsSourcesResult>;
	lookup(params: import('../../../../../.build/protocol/typescript/index.js').ExtensionsLookupParams): Promise<ExtensionsSearchResult>;
	search(params: ExtensionsSearchParams): Promise<ExtensionsSearchResult>;
	icon(params: ExtensionsIconParams): Promise<ExtensionsResourceContentDto | null>;
	get(params: ExtensionsGetParams): Promise<ExtensionsPackageDetailsDto>;
	download(params: ExtensionsDownloadParams): Promise<ExtensionsArtifactHandleDto>;
	install(params: ExtensionsInstallParams): Promise<ExtensionsInstalledPackageDto>;
	update(params: ExtensionsUpdateParams): Promise<ExtensionsInstalledPackageDto>;
	uninstall(params: ExtensionsUninstallParams): Promise<void>;
	listInstalled(): Promise<ExtensionsListInstalledResult>;
	editorExtensions(): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsEditorExtensionsResult>;
	setEditorExtensionPolicy(params: import('../../../../../.build/protocol/typescript/index.js').ExtensionsEditorExtensionPolicyParams): Promise<import('../../../../../.build/protocol/typescript/index.js').ExtensionsEditorExtensionsResult>;
	acquireCapability(params: ExtensionsAcquireCapabilityParams): Promise<ExtensionsAcquiredCapabilityDto>;
	releaseCapability(params: ExtensionsReleaseCapabilityParams): Promise<void>;
	openResource(params: ExtensionsOpenResourceParams): Promise<ExtensionsResourceContentDto>;
}
