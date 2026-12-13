import type { PluginCommandResultDto, PluginExportArchiveParams, PluginExportArchiveResult, PluginInstallArchiveParams, PluginInstallArchiveResult, PluginInstallLocalParams, PluginInstallLocalResult, PluginListResult, PluginPackageCommandParams } from '../../../../../.build/protocol/typescript/index.js';

export interface IPluginManagementApi {
	list(): Promise<PluginListResult>;
	installLocal(params: PluginInstallLocalParams): Promise<PluginInstallLocalResult>;
	installArchive(params: PluginInstallArchiveParams): Promise<PluginInstallArchiveResult>;
	exportArchive(params: PluginExportArchiveParams): Promise<PluginExportArchiveResult>;
	enable(params: PluginPackageCommandParams): Promise<PluginCommandResultDto>;
	disable(params: PluginPackageCommandParams): Promise<PluginCommandResultDto>;
	grant(params: PluginPackageCommandParams): Promise<PluginCommandResultDto>;
	revokeGrant(params: PluginPackageCommandParams): Promise<PluginCommandResultDto>;
	uninstall(params: PluginPackageCommandParams): Promise<PluginCommandResultDto>;
}
