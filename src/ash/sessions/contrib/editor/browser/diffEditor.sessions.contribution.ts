import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import '../../../../editor/contrib/diffEditorBreadcrumbs/browser/contribution.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { registerDiffEditorCommands } from '../../../../workbench/browser/parts/editor/diffEditorCommands.js';
import { IDiffEditorCommandsService, DiffEditorCommandsService } from '../../../../workbench/browser/parts/editor/diffEditorCommandsService.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { DIFF_EDITOR_ID } from '../../../../workbench/common/editor/diffEditorInput.js';
import { MULTI_DIFF_EDITOR_ID } from '../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorInput.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import type { DiffEditorViewMode } from '../../../../editor/common/config/editorOptions.js';
import { DiffEditorOptionsService } from '../../../../workbench/services/editor/browser/diffEditorOptionsService.js';
import { IDiffEditorOptionsService } from '../../../../workbench/services/editor/common/diffEditorOptionsService.js';
import { SessionChangesEditor } from '../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditor.js';

/** Diff commands change the Agents Window preference through its configuration owner. */
export class SessionsDiffEditorCommandsService extends DiffEditorCommandsService {
	constructor(
		@IEditorPart private readonly sessionsEditors: IEditorPart,
		@IEditorService editors: IEditorService,
		@IConfigurationService sessionsConfiguration: IConfigurationService,
		@IDiffEditorOptionsService private readonly options: IDiffEditorOptionsService,
	) {
		super(sessionsEditors, editors, sessionsConfiguration);
	}

	public override async toggleRenderSideBySide(): Promise<void> {
		if (this.isComparisonActive()) await this.options.toggleRenderSideBySide();
	}

	public override async setViewMode(mode: DiffEditorViewMode): Promise<void> {
		if (this.isComparisonActive()) await this.options.setViewMode(mode);
	}

	private isComparisonActive(): boolean {
		// A collapsed multi-file comparison may have no mounted diff control.
		const id = this.sessionsEditors.activePane?.id;
		return id === DIFF_EDITOR_ID || id === MULTI_DIFF_EDITOR_ID || id === SessionChangesEditor.ID;
	}
}

// The Agents renderer starts independently of the Workbench editor contribution.
registerSingleton(IDiffEditorOptionsService, DiffEditorOptionsService, InstantiationType.Delayed);
registerSingleton(IDiffEditorCommandsService, SessionsDiffEditorCommandsService, InstantiationType.Delayed);
registerDiffEditorCommands();
