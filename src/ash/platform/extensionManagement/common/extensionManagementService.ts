import type { Event } from '../../../base/common/event.js';
import { isRecord } from '../../../base/common/types.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export type ExtensionsCapabilityKind = 'skill' | 'mcp' | 'cli' | 'connector' | 'theme' | 'language' | 'localization' | 'executable' | 'editorExtension' | 'asset';

/** Product windows declared by a package manifest, separate from execution platforms. */
export enum ExtensionUiTarget { IDE = 'ide', Agents = 'agents' }

export interface ExtensionsRecommendationEnvironment {
	readonly catalog?: import('./extensionTipsService.js').ExtensionTips;
	readonly platform: 'macos' | 'linux' | 'windows' | 'other';
	readonly executables: readonly string[];
}

export interface ExtensionsSearchOptions {
	readonly packageType?: string;
	readonly limit?: number;
	readonly capabilityKind?: ExtensionsCapabilityKind;
	readonly languageId?: string;
}

export interface ExtensionsSearchPage {
	readonly packages: readonly ExtensionsPackageSummary[];
	readonly total: number;
	readonly nextCursor?: string;
}

export interface ExtensionsOpenOptions extends Pick<ExtensionsSearchOptions, 'capabilityKind' | 'languageId'> {
	readonly mode?: 'browse' | 'installed' | 'builtIn';
	readonly view?: 'extensions' | 'plugins' | 'skills' | 'mcp' | 'recommended';
	readonly query?: string;
}

export const OPEN_EXTENSIONS_COMMAND_ID = 'ash.extensions.open';
export const OPEN_INSTALLED_EXTENSIONS_COMMAND_ID = 'ash.extensions.installed';
export const OPEN_IDE_EXTENSIONS_CHANNEL = 'ash:extensions:open-ide';
export const IDE_EXTENSIONS_FRAGMENT = 'ashExtensions';

export function validateExtensionsOpenOptions(value: unknown): ExtensionsOpenOptions {
	if (!isRecord(value) || Object.keys(value).some(key => !['mode', 'view', 'query', 'capabilityKind', 'languageId'].includes(key))
		|| (value.mode !== undefined && value.mode !== 'browse' && value.mode !== 'installed' && value.mode !== 'builtIn')
		|| (value.view !== undefined && value.view !== 'extensions' && value.view !== 'plugins' && value.view !== 'skills' && value.view !== 'mcp' && value.view !== 'recommended')
		|| (value.query !== undefined && (typeof value.query !== 'string' || value.query.length > 2048))
		|| (value.languageId !== undefined && (typeof value.languageId !== 'string' || value.languageId.length > 256))
		|| (value.capabilityKind !== undefined && !['skill', 'mcp', 'cli', 'connector', 'theme', 'language', 'localization', 'executable', 'editorExtension', 'asset'].some(kind => kind === value.capabilityKind))) {
		throw new TypeError('Invalid Extensions navigation options');
	}
	return value as ExtensionsOpenOptions;
}

export interface ExtensionsPackageRef {
	readonly id: string;
	readonly version: string;
	readonly digest: string;
}

export interface ExtensionsPackageSummary {
	readonly recommendationRank?: number;
	readonly updatedAt?: string;
	readonly hasIcon?: boolean;
	readonly id: string;
	readonly version: string;
	readonly packageType: string;
	readonly displayName: string;
	readonly description: string;
	readonly uiTargets?: readonly ExtensionUiTarget[];
	readonly iconSlug?: string;
}

export interface ExtensionsCapabilityDescriptor {
	readonly reference: { readonly id: string; };
	readonly kind: ExtensionsCapabilityKind;
	readonly id: string;
	readonly contractVersion: string;
	readonly permissions: readonly string[];
	readonly authenticationProvider: string | null;
}

/** Signed presentation data for one declared server. Never grants a connection or tool. */
export interface ExtensionsMcpPreview {
	readonly apiUrl: string | null;
	readonly mcpUrl: string | null;
	readonly hosting: string | null;
	readonly label?: string;
	readonly description?: string;
	readonly tools: readonly string[];
	readonly connectors: Readonly<Record<string, string>>;
}

export interface ExtensionsAvailableCapability {
	readonly mcpPreview?: ExtensionsMcpPreview;
	readonly kind: ExtensionsCapabilityKind;
	readonly id: string;
	readonly contractVersion: string;
	readonly permissions: readonly string[];
	readonly authenticationProvider: string | null;
}

/** Catalog facts are independent of installation and activation. */
export interface ExtensionReleaseMetadata {
	readonly developer?: { readonly name: string; readonly verified: boolean; };
	readonly updatedAt?: string;
	/** Signed ZIP length, excluding separately downloaded dependencies. */
	readonly archiveSizeBytes?: number;
	readonly downloadSizeBytes?: number;
	readonly installedSizeBytes?: number;
}

export interface ExtensionsPackageDetails extends ExtensionReleaseMetadata {
	readonly package: ExtensionsPackageRef;
	readonly packageType: string;
	readonly displayName: string;
	readonly description: string;
	readonly overview?: string;
	readonly license: string;
	readonly source: 'official' | 'thirdParty' | 'offline';
	readonly upstream: {
		readonly registry: 'officialMcp';
		readonly name: string;
		readonly version: string;
		readonly recordUrl: string;
		readonly repositoryUrl: string | null;
	} | null;
	readonly capabilities: readonly ExtensionsAvailableCapability[];
	readonly uiTargets?: readonly ExtensionUiTarget[];
}

export interface ExtensionsInstalledPackage {
	readonly firstInstalledAt?: number;
	readonly installedSizeBytes?: number;
	readonly successorId?: string;
	readonly summary?: ExtensionsPackageSummary;
	readonly installationId: string;
	readonly package: ExtensionsPackageRef;
	readonly state: 'installed' | 'pendingRemoval';
	readonly capabilities: readonly ExtensionsCapabilityDescriptor[];
}

export type ExtensionsEditorExtensionPolicyAction = 'enable' | 'disable' | 'grant' | 'revoke';
export interface ExtensionsEditorExtensionPolicy {
	readonly installationId: string;
	readonly package: ExtensionsPackageRef;
	readonly entrypoint: string | null;
	readonly executionKind?: 'node' | 'native';
	readonly enabled: boolean;
	readonly granted: boolean;
}
export interface ExtensionsEditorExtensions {
	readonly revision: number;
	readonly extensions: readonly ExtensionsEditorExtensionPolicy[];
}

export type PluginToolPermission = 'allow' | 'ask' | 'deny';

export interface PluginToolDetails {
	readonly description: string;
	readonly inputs: readonly {
		readonly name: string;
		readonly types: readonly string[];
		readonly required: boolean;
		readonly description?: string;
	}[];
	readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface PluginTool {
	readonly name: string;
	readonly definitionDigest: string;
	readonly title?: string;
	readonly description: string;
	readonly readOnly: boolean;
	readonly permission: PluginToolPermission;
}

export interface ExtensionsBuiltInProvider {
	readonly connectorId?: string;
	/** Omitted when the provider has no tool catalog or it could not be loaded. An empty list is authoritative. */
	readonly tools?: readonly PluginTool[];
	readonly id: string;
	readonly enabled: boolean;
	readonly running: boolean;
}

export interface ExtensionsBuiltInProviders {
	readonly revision: number;
	/** The connected backend decides whether this connection may change provider enablement. */
	readonly canChangeEnablement: boolean;
	readonly providers: readonly ExtensionsBuiltInProvider[];
	readonly installedTools?: Readonly<Record<string, readonly PluginTool[]>>;
}

/** Renderer-ready catalog projection retained by the Workbench Extensions service. */
export interface ExtensionsBrowseSnapshot {
	readonly query: string;
	readonly options: ExtensionsSearchOptions;
	readonly packages: readonly ExtensionsPackageSummary[];
	readonly installed: readonly ExtensionsInstalledPackage[];
	readonly unavailableSources: readonly string[];
}

export type ExtensionsActivationSpec =
	| { readonly kind: 'skill'; readonly contractVersion: string; readonly resource: { readonly id: string; }; }
	| { readonly kind: 'mcp'; readonly contractVersion: string; readonly transport: { readonly type: 'stdio'; readonly executable: { readonly id: string; }; readonly args: readonly string[]; } | { readonly type: 'streamableHttp'; readonly url: string; }; readonly networkHosts: readonly string[]; }
	| { readonly kind: 'connector'; readonly contractVersion: string; readonly authenticationProvider: string | null; readonly mcp: { readonly id: string; } | null; }
	| { readonly kind: 'theme'; readonly contractVersion: string; readonly manifest: { readonly id: string; }; }
	| { readonly kind: 'language'; readonly contractVersion: string; readonly manifest: { readonly id: string; }; }
	| { readonly kind: 'localization'; readonly contractVersion: string; readonly catalog: { readonly id: string; }; }
	| { readonly kind: 'executable' | 'cli'; readonly contractVersion: string; readonly runtime: 'direct' | 'node'; readonly entrypoint: { readonly id: string; }; };

export interface ExtensionsAcquiredCapability {
	readonly lease: { readonly id: string; readonly capability: { readonly id: string; }; readonly installationId: string; };
	readonly spec: ExtensionsActivationSpec;
}

export interface ExtensionRegistrySource {
	readonly id: string;
	readonly kind: 'ash';
	readonly enabled: boolean;
	readonly productOwned: boolean;
}

export interface ExtensionRegistrySources {
	readonly revision: number;
	readonly sources: readonly ExtensionRegistrySource[];
}

export interface AshExtensionSource {
	readonly sourceId: string;
	readonly metadataBaseUrl: string;
	readonly targetsBaseUrl: string;
	readonly trustedRootJson: string;
}

export interface ExtensionUpdatePolicy {
	readonly autoCheckUpdates: boolean;
	readonly autoUpdate: boolean;
}

export interface ExtensionUpdatesSnapshot {
	readonly revision: number;
	readonly policy: ExtensionUpdatePolicy;
	readonly canManage: boolean;
	readonly checking: boolean;
	readonly lastCheckedAt: number | undefined;
	readonly available: readonly { readonly installationId: string; readonly current: ExtensionsPackageRef; readonly available: ExtensionsPackageRef; }[];
	readonly updated: readonly ExtensionsPackageRef[];
	readonly failures: readonly string[];
}

/** Frontend Extensions business capability, independent of distribution and package internals. */
export interface IExtensionManagementService {
	readonly _serviceBrand: undefined;
	recommendationEnvironment(): Promise<ExtensionsRecommendationEnvironment>;
	searchPage(query: string, options: ExtensionsSearchOptions & { readonly sourceId: string; readonly pageSize: number; readonly cursor?: string; readonly forceRefresh?: boolean; }): Promise<ExtensionsSearchPage>;
	readonly onDidChangeInstalled: Event<void>;
	updates(): Promise<ExtensionUpdatesSnapshot>;
	setUpdatePolicy(policy: ExtensionUpdatePolicy, expectedRevision: number): Promise<ExtensionUpdatesSnapshot>;
	checkForUpdates(): Promise<ExtensionUpdatesSnapshot>;
	sources(): Promise<ExtensionRegistrySources>;
	addSource(source: AshExtensionSource, expectedRevision: number): Promise<ExtensionRegistrySources>;
	setSourceEnabled(sourceId: string, enabled: boolean, expectedRevision: number): Promise<ExtensionRegistrySources>;
	/** Exact source-qualified catalog matches for local resources, independent of search pages. */
	cachedLookup(packageIds: readonly string[]): ExtensionsBrowseSnapshot | undefined;
	lookup(packageIds: readonly string[]): Promise<ExtensionsBrowseSnapshot>;
	cachedBrowse(query: string, options?: ExtensionsSearchOptions): ExtensionsBrowseSnapshot | undefined;
	browse(query: string, options?: ExtensionsSearchOptions): Promise<ExtensionsBrowseSnapshot>;
	refreshBrowse(query: string, options?: ExtensionsSearchOptions): Promise<ExtensionsBrowseSnapshot>;
	search(query: string, options?: ExtensionsSearchOptions): Promise<readonly ExtensionsPackageSummary[]>;
	getPackageIcon(packageId: string, version: string): Promise<string | undefined>;
	get(packageId: string, version?: string, options?: { readonly forceRefresh?: boolean; }): Promise<ExtensionsPackageDetails>;
	download(packageId: string, version?: string): Promise<{ readonly id: string; readonly package: ExtensionsPackageRef; }>;
	install(packageId: string, version?: string): Promise<ExtensionsInstalledPackage>;
	update(installationId: string, version?: string): Promise<ExtensionsInstalledPackage>;
	uninstall(installationId: string, mode?: 'ifUnused' | 'whenUnused'): Promise<void>;
	listInstalled(): Promise<readonly ExtensionsInstalledPackage[]>;
	listEditorExtensions(): Promise<ExtensionsEditorExtensions>;
	listBuiltInProviders(): Promise<ExtensionsBuiltInProviders>;
	getToolDetails(id: string, tool: string): Promise<PluginToolDetails>;
	setToolPermission(id: string, tools: readonly PluginTool[], permission: PluginToolPermission, expectedRevision: number): Promise<ExtensionsBuiltInProviders>;
	setBuiltInProviderEnabled(id: string, enabled: boolean, expectedRevision: number): Promise<ExtensionsBuiltInProviders>;
	setEditorExtensionPolicy(extension: ExtensionsEditorExtensionPolicy, action: ExtensionsEditorExtensionPolicyAction, expectedRevision: number): Promise<ExtensionsEditorExtensions>;
	acquireCapability(capabilityId: string): Promise<ExtensionsAcquiredCapability>;
	releaseCapability(leaseId: string): Promise<void>;
	openResource(leaseId: string, resourceId: string): Promise<{ readonly mediaType: string; readonly dataBase64: string; }>;
}

export const IExtensionManagementService = createServiceIdentifier<IExtensionManagementService>('extensionManagementService');

/** Prefer the active installation under the current identity over a retiring predecessor. */
export function findPackageInstallation(installed: readonly ExtensionsInstalledPackage[], id: string): ExtensionsInstalledPackage | undefined {
	const exact = installed.filter(item => item.package.id === id);
	const active = exact.filter(item => item.state === 'installed');
	return active.reduce<ExtensionsInstalledPackage | undefined>((best, item) =>
		!best || isNewerStableVersion(item.package.version, best.package.version) ? item : best, undefined) ?? exact[0]
		?? installed.find(item => item.successorId === id && item.state === 'installed')
		?? installed.find(item => item.successorId === id);
}

export function canUpdatePackage(current: ExtensionsInstalledPackage, id: string, version: string): boolean {
	return current.state === 'installed' && (current.successorId ?? current.package.id) === id
		&& isNewerStableVersion(version, current.package.version);
}

export function isNewerStableVersion(candidate: string, installed: string): boolean {
	const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[\w.-]+)?(?:\+[\w.-]+)?$/u;
	const next = semver.exec(candidate);
	const current = semver.exec(installed);
	if (!next || !current || next[4]) return false;
	for (let index = 1; index <= 3; index++) {
		const difference = BigInt(next[index]) - BigInt(current[index]);
		if (difference !== 0n) return difference > 0n;
	}
	return current[4] !== undefined;
}
