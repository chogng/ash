import { URI } from '../../../../../base/common/uri.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IEditorPart } from '../../../../../workbench/browser/parts/editor/editorPart.js';
import { IEditorService, type EditorOpenTarget } from '../../../../../workbench/services/editor/common/editorService.js';
import { EditorInputCapabilities, type IResourceEditorInput } from '../../../../../workbench/common/editor.js';
import { SessionChangesEditorInput } from '../../../changes/browser/sessionChangesEditorInput.js';
import { DockedEditorInput } from '../../../../../workbench/browser/parts/editor/dockedEditorInput.js';
import { ISessionsService, type SessionsViewSelection } from '../../../../services/sessions/browser/sessionsService.js';
import { ISessionChangesService } from '../../../../../workbench/services/sessions/common/sessionChangesService.js';
import type { IEditorGroupView } from '../../../../../workbench/browser/parts/editor/editor.js';

/** Reconciles retained Changes tabs without creating editors for empty sessions. */
export class DesktopDockedTabsCoordinator extends Disposable {
	constructor(private readonly pageGroupId: number, @IEditorPart private readonly editor: IEditorPart, @IEditorService private readonly editors: IEditorService, @ISessionChangesService private readonly changes: ISessionChangesService, @ISessionsService private readonly sessions: ISessionsService) { super(); }

	private get documentGroups() { return this.editor.groups.filter(group => group.id !== this.pageGroupId); }

	private isCurrent(selection: SessionsViewSelection): boolean {
		if (this.isDisposed) { return false; }
		const active = this.sessions.activeSelection;
		return active?.kind === 'session' && selection.kind === 'session'
			? active.active.session.sessionId === selection.active.session.sessionId && active.active.threadId === selection.active.threadId
			: active?.kind === 'untitled' && selection.kind === 'untitled' && active.session.untitledSessionId === selection.session.untitledSessionId;
	}

	public async reconcile(selection: SessionsViewSelection, _detailsOnly: boolean, groups: readonly IEditorGroupView[] = this.documentGroups): Promise<void> {
		if (!this.isCurrent(selection)) { return; }
		const changes = new SessionChangesEditorInput(selection);
		for (const group of groups) {
			for (const input of group.inputs.filter(input => input.resource.scheme === 'ash-session-changes' && input.resource.toString() !== changes.resource.toString())) {
				try { await group.replaceEditor(input, changes); }
				catch (error) {
					if (!this.isCurrent(selection) || !this.documentGroups.includes(group)) { return; }
					throw error;
				}
				if (!this.isCurrent(selection) || !this.documentGroups.includes(group)) { return; }
			}
		}
		for (const group of groups) {
			for (const input of group.inputs) {
				if (input instanceof DockedEditorInput) {
					input.capabilities = EditorInputCapabilities.None;
					await this.editors.openEditor(input, { pinned: true, preserveFocus: true, inactive: true }, { groupId: group.id });
					if (!this.isCurrent(selection) || !this.documentGroups.includes(group)) { return; }
				}
			}
		}
	}

	public async openChanges(target?: EditorOpenTarget): Promise<void> {
		if (this.isDisposed) { return; }
		const selection = this.sessions.activeSelection;
		const resource = selection ? new SessionChangesEditorInput(selection).sessionResource : URI.parse('ash-session:/draft/empty');
		await this.changes.openChangesEditor(resource, { changesetSelection: { kind: 'id', id: undefined } }, target);
	}

	public isManaged(input: IResourceEditorInput): boolean {
		return input instanceof DockedEditorInput;
	}
}
