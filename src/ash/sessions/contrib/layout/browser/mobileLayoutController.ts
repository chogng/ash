import type { ISessionEditorWorkingSetHost } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { BaseLayoutController } from './baseSessionLayoutController.js';

/** Restoring a working set never reveals an editor over a phone conversation. */
export class MobileLayoutController extends BaseLayoutController {
	protected override registerEditorVisibility(): void {
		this._register(this.editors.onDidVisibleEditorsChange(() => {
			if (!this.isRestoringEditors && !this.editor.mainPart.hasContent) this.layout.hidePart('editor');
		}));
	}

	protected override applyPageWorkingSet(): void {
		this.layout.hidePart('auxiliarybar');
	}

	protected override async applyEditorVisibility(host: ISessionEditorWorkingSetHost, signal: AbortSignal): Promise<void> {
		if (signal.aborted || this.isDisposed) return;
		this.layout.hidePart('editor');
		await host.onRestored(signal);
	}
}
