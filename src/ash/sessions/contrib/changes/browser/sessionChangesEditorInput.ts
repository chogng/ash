import { URI } from '../../../../base/common/uri.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { SessionsViewSelection } from '../../../services/sessions/browser/sessionsService.js';
import { DockedEditorInput } from '../../../../workbench/browser/parts/editor/dockedEditorInput.js';
import { EditorInputSerializers, requireRecord, requireString } from '../../../../workbench/services/editor/common/editorInputSerializer.js';
import type { ISessionChangesEditorOptions } from '../../../../workbench/services/sessions/common/sessionChangesService.js';
import './media/sessionChangesEditorInput.css';

/** Session identity persists independently of the resolved diff documents. */
export class SessionChangesEditorInput extends DockedEditorInput {
	public readonly contentType = 'application/vnd.ash.session-changes';
	public readonly resource: URI;
	constructor(selection: SessionsViewSelection | URI, public readonly changesetSelection?: ISessionChangesEditorOptions['changesetSelection']) {
		super();
		this.resource = selection instanceof URI ? selection.with({ scheme: 'ash-session-changes' }) : SessionChangesEditorInput.resourceForSelection(selection);
	}
	public static resourceForSelection(selection: SessionsViewSelection): URI {
		return selection.kind === 'session'
			? URI.from({ scheme: 'ash-session-changes', path: `/${selection.active.session.sessionId}`, query: new URLSearchParams({ thread: selection.active.threadId }).toString() })
			: URI.from({ scheme: 'ash-session-changes', path: `/draft/${selection.session.untitledSessionId}` });
	}
	public get label(): string { return localize('sessions.changes.title', 'Changes'); }
	public getIcon(): typeof Lxicon.diff { return Lxicon.diff; }
	public getLabelExtraClasses(): readonly string[] { return ['ash-session-changes-editor-label']; }
	public get sessionResource(): URI { return this.resource.with({ scheme: 'ash-session' }); }
}

EditorInputSerializers.registerStatic({
	typeId: 'sessions.editorInput.changes',
	canSerialize: input => input.resource.scheme === 'ash-session-changes',
	serialize: input => ({
		resource: input.resource.toString(),
		changesetId: input instanceof SessionChangesEditorInput
			? (input.changesetSelection?.kind === 'transient' ? input.changesetSelection.changeset.id
				: input.changesetSelection?.kind === 'id' ? input.changesetSelection.id : undefined)
			: undefined,
		repositoryId: input instanceof SessionChangesEditorInput && input.changesetSelection?.kind === 'id' ? input.changesetSelection.repositoryId : undefined,
		turnId: input instanceof SessionChangesEditorInput && input.changesetSelection?.kind === 'turn' ? input.changesetSelection.turnId : undefined,
	}),
	deserialize: value => {
		const record = requireRecord(value, 'session Changes input');
		const resource = URI.parse(requireString(record.resource, 'session Changes resource'));
		if (resource.scheme !== 'ash-session-changes' || !resource.path.startsWith('/') || resource.path.length < 2) {
			throw new TypeError('Invalid session Changes resource');
		}
		if (record.turnId !== undefined) {
			return new SessionChangesEditorInput(resource, { kind: 'turn', turnId: requireString(record.turnId, 'session Turn ID') });
		}
		const repositoryId = record.repositoryId === undefined ? undefined : requireString(record.repositoryId, 'session repository ID');
		const id = record.changesetId === undefined ? undefined : requireString(record.changesetId, 'session changeset ID');
		return new SessionChangesEditorInput(resource, id === undefined && repositoryId === undefined ? undefined : { kind: 'id', id, ...(repositoryId && { repositoryId }) });
	},
});
