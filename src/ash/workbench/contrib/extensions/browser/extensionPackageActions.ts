import { timeout, promiseWithResolvers } from '../../../../base/common/async.js';
import { IConnectorService, type ConnectorCatalogView } from '../../../../platform/connectors/common/connectorService.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { describePluginPermission } from './agentPluginActions.js';
import { getMarketplaceConnectorId, getMarketplaceMcpServerId } from './extensionsActions.js';
import { getPluginToolPreviews } from './agentPluginEditor/pluginToolPreview.js';
import { localize } from '../../../../nls.js';
import type { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ExtensionUiTarget, type IExtensionManagementService, type ExtensionsInstalledPackage, type ExtensionsPackageDetails, isNewerStableVersion } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { type INotificationService, Severity } from '../../../../platform/notification/common/notification.js';

function needsReview(capability: ExtensionsPackageDetails['capabilities'][number]): boolean {
	return capability.permissions.length > 0 || capability.kind === 'mcp';
}

export function describePackagePermissions(permissions: readonly string[]): string {
	return permissions.map(value => {
		if (value === 'process') return localize({ bundle: 'ash.extensions', key: 'permissionLocalProcess' }, 'Run a packaged program');
		if (value.startsWith('desktop:')) return localize({ bundle: 'ash.extensions', key: 'permissionDesktopApplication' }, 'Access desktop application {0} through a restricted interface', value.slice('desktop:'.length));
		if (value.startsWith('process:')) return describePluginPermission({ type: 'process', executable: value.slice('process:'.length) });
		if (value === 'directory:read' || value === 'directory:write') return describePluginPermission({ type: 'directory', access: value === 'directory:read' ? 'read' : 'write' });
		return describePluginPermission({ type: 'network', hosts: [value] });
	}).join(', ');
}

export async function confirmExtensionUpdate(dialogs: Pick<IDialogService, 'confirm'>, details: ExtensionsPackageDetails, installation: ExtensionsInstalledPackage): Promise<boolean> {
	const added = details.capabilities.filter(needsReview).flatMap(capability => {
		const previous = installation.capabilities.find(item => item.kind === capability.kind && item.id === capability.id);
		const permissions = capability.permissions.filter(value => !previous?.permissions.includes(value));
		return permissions.length || !capability.permissions.length ? [{ ...capability, permissions }] : [];
	});
	if (!added.length) return true;
	const review = await dialogs.confirm({
		message: localize({ bundle: 'ash.extensions', key: 'reviewUpdatePermissions' }, 'Review permissions before updating {0} to {1}', details.displayName, details.package.version),
		detail: describeExtensionCapabilities({ ...details, capabilities: added }),
		primaryButton: localize({ bundle: 'ash.extensions', key: 'update' }, 'Update'),
	});
	return review.confirmed;
}

export async function changeExtensionPackage(service: IExtensionManagementService, dialogs: Pick<IDialogService, 'confirm'>, notifications: INotificationService, operation: 'install' | 'update' | 'uninstall', details: ExtensionsPackageDetails | undefined, installation?: ExtensionsInstalledPackage, target = ExtensionUiTarget.IDE, instantiation?: IInstantiationService): Promise<ExtensionsInstalledPackage | null | undefined> {
	if (operation === 'uninstall' && installation) {
		const review = await dialogs.confirm({
			title: localize({ bundle: 'ash.extensions', key: 'uninstallTitle' }, 'Uninstall extension'),
			message: localize({ bundle: 'ash.extensions', key: 'uninstallMessage' }, 'Uninstall {0} {1}?', installation.package.id, installation.package.version),
			detail: localize({ bundle: 'ash.extensions', key: 'uninstallReview' }, 'This removes all capabilities in this package:\n{0}\nActive consumers may delay removal.', describeExtensionCapabilities(installation)),
			primaryButton: localize({ bundle: 'ash.extensions', key: 'uninstall' }, 'Uninstall'),
		});
		if (!review.confirmed) { return undefined; }
		await service.uninstall(installation.installationId);
		return null;
	}
	if (operation === 'update' && installation) {
		const id = installation.successorId ?? installation.package.id;
		if (!details || details.package.id !== id || details.package.version === installation.package.version) {
			details = await service.get(id, undefined, { forceRefresh: true });
		}
		if (details.package.id !== id || !isNewerStableVersion(details.package.version, installation.package.version)) {
			notifications.info(localize({ bundle: 'ash.extensions', key: 'noNewerRelease' }, 'No newer stable version is available for {0}.', details.displayName));
			return undefined;
		}
		if (!await confirmExtensionUpdate(dialogs, details, installation)) return undefined;
		return service.update(installation.installationId, details.package.version);
	}
	if (operation !== 'install' || !details) { return undefined; }
	if (target !== ExtensionUiTarget.Agents || details.capabilities.some(needsReview)) {
		const label = localize({ bundle: 'ash.extensions', key: 'install' }, 'Install');
		const review = await dialogs.confirm({
			title: label,
			message: localize({ bundle: 'ash.extensions', key: 'installMessage' }, '{0} {1} {2}?', label, details.displayName, details.package.version),
			detail: localize({ bundle: 'ash.extensions', key: 'installReview' }, '{0}\nSource: {1}\n{2}\nAll capabilities in this package are installed together.', details.package.id, details.source === 'official' ? localize({ bundle: 'ash.extensions', key: 'official' }, 'Official package') : localize({ bundle: 'ash.extensions', key: 'thirdParty' }, 'Third-party package'), describeExtensionCapabilities(details)),
			primaryButton: label,
		});
		if (!review.confirmed) { return undefined; }
	}
	const result = await service.install(details.package.id, details.package.version);
	if (result.state === 'installed' && result.capabilities.some(capability => capability.kind === 'skill')) {
		notifications.notify({
			severity: Severity.Info,
			success: true,
			message: localize({ bundle: 'ash.extensions', key: 'skillInstalled' }, '{0} is installed and ready to use.', details.displayName),
		});
	}
	if (instantiation && result.state === 'installed' && result.package.id === details.package.id && details.source === 'official'
		&& result.capabilities.some(capability => capability.kind === 'connector')) {
		offerPackageSignIn(result.package.id, 'marketplace', instantiation, dialogs, notifications);
	}
	return result;
}

/** Installation and public lookups never depend on completing the browser flow. */
export function offerPackageSignIn(id: string, source: 'marketplace' | 'local', instantiation: IInstantiationService, dialogs: Pick<IDialogService, 'confirm'>, notifications: INotificationService): void {
	if (id !== (source === 'marketplace' ? 'ash.openalex@ash' : 'ash/openalex')) { return; }
	const connector = source === 'marketplace' ? getMarketplaceConnectorId(id, 'openalex') : `${id}:connector:openalex`;
	const server = source === 'marketplace' ? getMarketplaceMcpServerId(id, 'openalex') : `plugin:${id}:mcp:openalex`;
	const connections = instantiation.get(IConnectorService);
	void offerOptionalSignIn(connections, dialogs, connector, server).catch(() => {
		notifications.info(localize({ bundle: 'ash.extensions', key: 'optionalLoginIncomplete' }, 'Sign-in did not finish. Public search is still available. Sign in later from Connections.'));
	});
}

export async function offerOptionalSignIn(connections: Pick<IConnectorService, 'list' | 'connectOAuth' | 'onDidChange'>, dialogs: Pick<IDialogService, 'confirm'>, connectorId: string, serverId: string): Promise<void> {
	// Activation publishes the connector after installation. Subscribe before the
	// first read so the first catalog update cannot fall between read and wait.
	const ready = promiseWithResolvers<void>();
	const listener = connections.onDidChange(() => ready.resolve());
	let catalog: ConnectorCatalogView;
	try {
		catalog = await connections.list();
		if (!catalog.connectors.some(item => item.id === connectorId)) {
			const deadline = timeout(3000);
			try { await Promise.race([ready.promise, deadline]); }
			finally { deadline.cancel(); }
			catalog = await connections.list();
		}
	} finally {
		listener.dispose();
	}
	const connector = catalog.connectors.find(item => item.id === connectorId && item.mcpDeclarationId === serverId);
	if (!connector?.canConnectOAuth || !connector.oauthMethods.includes('browser') || connector.state.status !== 'disconnected') { return; }
	const choice = await dialogs.confirm({
		title: connector.displayName,
		message: localize({ bundle: 'ash.extensions', key: 'optionalLoginQuestion' }, 'Sign in to {0}?', connector.displayName),
		detail: localize({ bundle: 'ash.extensions', key: 'optionalLoginDetail' }, 'Sign in through the browser to use the account’s own allowance. Public search uses a shared network allowance. Sign-in is also available later from Connections.'),
		primaryButton: localize({ bundle: 'ash.extensions', key: 'optionalLoginAction' }, 'Sign in to {0}', connector.displayName),
		cancelButton: localize({ bundle: 'ash.extensions', key: 'optionalLoginLater' }, 'Not now'),
	});
	if (choice.confirmed) {
		await connections.connectOAuth(connector, catalog.generation);
	}
}

export function describeExtensionCapabilities(details: ExtensionsPackageDetails | ExtensionsInstalledPackage, release?: ExtensionsPackageDetails): string {
	const previews = getPluginToolPreviews(details, release);
	const notice = 'packageType' in details && details.packageType === 'editorExtension' ? localize({ bundle: 'ash.extensions', key: 'declarativeOnly' }, 'Installation loads supported themes, syntax and snippets without running scripts. Enable or disable the whole extension in its details. JavaScript execution requires separate authorization.') : '';
	const rows = details.capabilities.map(({ kind, id, permissions }) => {
		const server = kind === 'mcp' ? previews.get(id) : undefined;
		const label = kind === 'connector' ? localize({ bundle: 'ash.extensions', key: 'connectorCapability' }, 'Connector: {0}', id)
			: kind === 'skill' ? localize({ bundle: 'ash.extensions', key: 'skillCapability' }, 'Skill: {0}', id)
				: server?.label ? localize({ bundle: 'ash.extensions', key: 'mcpCapabilityDescription' }, 'MCP: {0} — {1}', id, server.label)
					: `${kind}: ${id}`;
		const line = server?.description ? label + '\n' + server.description : label;
		if (kind === 'mcp' && !permissions.length) return line + '\n' + localize({ bundle: 'ash.extensions', key: 'unknownMcpPermissions' }, 'The registry did not provide the permissions for this MCP server.');
		return permissions.length ? line + '\n' + localize({ bundle: 'ash.extensions', key: 'localExtensionPermissions' }, 'Requested permissions: {0}', describePackagePermissions(permissions)) : line;
	});
	return [notice, ...rows].filter(Boolean).join('\n');
}
