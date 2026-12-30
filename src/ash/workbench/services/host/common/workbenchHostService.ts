import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export interface WorkbenchTextDownload {
	readonly fileName: string;
	readonly content: string;
	readonly mediaType: string;
}

/** Window-host operations available without exposing the Workbench DOM root. */
export interface IWorkbenchHostService {
	readonly _serviceBrand: undefined;
	downloadText(download: WorkbenchTextDownload): void;
	/** Opens the local profile TOML when this window's host provides an editor. */
}

export const IWorkbenchHostService = createServiceIdentifier<IWorkbenchHostService>('workbenchHostService');
