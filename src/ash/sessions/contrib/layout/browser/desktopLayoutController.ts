import { DockedEditorInput } from '../../../../workbench/browser/parts/editor/dockedEditorInput.js';
import type { ISessionEditorWorkingSetHost } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { BaseLayoutController } from './baseSessionLayoutController.js';

/** Applies the desktop editor and details presentation after a working-set switch. */
export class DesktopLayoutController extends BaseLayoutController {
	protected override registerEditorVisibility(host: ISessionEditorWorkingSetHost): void {
		const canUpdateVisibility = () => host.isDocumentEntry() && host.canCapture() && !this.isRestoringEditors;
		this._register(this.editors.onDidVisibleEditorsChange(() => {
			if (!canUpdateVisibility()) return;
			const hasVisibleTabs = this.editor.documentGroups.some(group => this.editor.isGroupVisible(group.id) && !!group.activeInput);
			if (hasVisibleTabs && (this.layout.isPartRequested('editor') || !(this.editors.activeEditor instanceof DockedEditorInput))) {
				this.layout.showPart('editor');
			} else {
				this.layout.hidePart('editor');
			}
		}));
		this._register(this.editor.onDidCloseLastDocumentEditor(canUpdateVisibility, restoreFocus => {
			this.layout.hidePart('editor');
			if (restoreFocus) this.layout.focus();
		}));
	}

	protected override async applyEditorVisibility(host: ISessionEditorWorkingSetHost, signal: AbortSignal, visibility: { readonly editor: boolean; readonly auxiliarybar: boolean; } | undefined): Promise<void> {
		// Restoring two already closed panes would lay out the outgoing sidebar again.
		if (visibility && (visibility.editor || visibility.auxiliarybar || this.layout.isPartRequested('editor')
			|| this.layout.isPartRequested('auxiliarybar') || !this.layout.isPartAvailable('sessions'))) {
			this.layout.updateParts(() => {
				for (const part of ['editor', 'auxiliarybar'] as const) {
					if (visibility[part]) this.layout.showPart(part);
					else this.layout.hidePart(part);
				}
			});
		}
		if (signal.aborted || this.isDisposed) return;
		this.editor.activateDocumentGroup();
		await host.onRestored(signal);
		if (!signal.aborted && !this.isDisposed && host.isDocumentEntry() && this.editor.filesDetailsOpen && this.layout.isPartVisible('editor')
			&& this.editor.filesPart.fileGroups.some(group => this.editor.isGroupVisible(group.id))) {
			this.editor.filesPart.showDetails();
		}
	}
}
