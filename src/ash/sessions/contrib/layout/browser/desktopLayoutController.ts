import { DockedEditorInput } from '../../../../workbench/browser/parts/editor/dockedEditorInput.js';
import type { IPageWorkingSet } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import type { ISessionEditorWorkingSetHost } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { BaseLayoutController, type ISessionPartVisibility } from './baseSessionLayoutController.js';

/** Applies the desktop editor and details presentation after a working-set switch. */
export class DesktopLayoutController extends BaseLayoutController {
	protected override applyPageWorkingSet({ id, detailsContainerId }: IPageWorkingSet, visibility: ISessionPartVisibility | undefined): void {
		this.layout.updateParts(() => {
			const dock = id && detailsContainerId ? { host: 'page' as const, containerId: detailsContainerId, selectedTab: this.getViewState(id, 'auxiliarybar') } : undefined;
			this.layout.setAuxiliaryBarDocked(dock);
			if (dock && (visibility?.auxiliarybar ?? true)) this.layout.showPart('auxiliarybar');
			else this.layout.hidePart('auxiliarybar');
		});
	}

	protected override registerEditorVisibility(host: ISessionEditorWorkingSetHost): void {
		const canUpdateVisibility = () => host.isDocumentEntry() && host.canCapture() && !this.isRestoringEditors;
		this._register(this.editors.onDidVisibleEditorsChange(() => {
			if (!canUpdateVisibility()) return;
			const visibleGroups = this.editor.documentGroups.filter(group => this.editor.isGroupVisible(group.id));
			const hasVisibleTabs = visibleGroups.some(group => !!group.activeInput);
			// Closing the active tab publishes a change before its successor becomes active.
			if (!hasVisibleTabs && visibleGroups.some(group => !this.editor.isGroupEmpty(group.id))) return;
			if (hasVisibleTabs && (this.layout.isPartRequested('editor') || !(this.editors.activeEditor instanceof DockedEditorInput))) {
				this.layout.showPart('editor');
			} else {
				this.layout.hidePart('editor');
			}
		}));
	}

	protected override async applyEditorVisibility(host: ISessionEditorWorkingSetHost, signal: AbortSignal, visibility: ISessionPartVisibility | undefined): Promise<void> {
		// Restoring two already closed panes would lay out the outgoing sidebar again.
		if (visibility && (visibility.editor || visibility.auxiliarybar || this.layout.isPartRequested('editor')
			|| this.layout.isPartRequested('auxiliarybar') || !this.layout.isPartAvailable('sessions'))) {
			this.layout.updateParts(() => {
				for (const part of ['editor', 'auxiliarybar'] as const) {
					if (visibility[part]) this.layout.showPart(part);
					else this.layout.hidePart(part);
				}
				if (visibility.editorContentHidden && this.editor.fileEditorsVisible) this.editor.mainPart.setEditorVisible(false);
			});
		}
		if (signal.aborted || this.isDisposed) return;
		this.editor.activateDocumentGroup();
		if (this.layout.isPartRequested('editor') && !this.editor.mainPart.hasContent) {
			this.editor.showEmptyGroup();
		}
		await host.onRestored(signal);
	}
}
