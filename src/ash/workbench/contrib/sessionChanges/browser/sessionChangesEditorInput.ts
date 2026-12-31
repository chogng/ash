import { URI } from '../../../../base/common/uri.js';
import { extUri } from '../../../../base/common/resources.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { SessionsViewSelection } from '../../../services/sessions/browser/visibleSessions.js';
import { DockedEditorInput } from '../../../browser/parts/editor/dockedEditorInput.js';
import { EditorInputCapabilities, type IResourceEditorInput, editorFactoryRegistry, requireRecord, requireString } from '../../../common/editor.js';
import type { ISessionChangesEditorOptions } from '../../../services/sessions/common/sessionChangesService.js';
import type { IEditorGroupView } from '../../../browser/parts/editor/editor.js';
import './media/sessionChangesEditorInput.css';

/** Session identity persists independently of the resolved diff documents. */
export class SessionChangesEditorInput extends DockedEditorInput {
	public readonly contentType = 'application/vnd.ash.session-changes';
	public readonly resource: URI;
	constructor(
		selection: SessionsViewSelection | URI,
		public readonly changesetSelection?: ISessionChangesEditorOptions['changesetSelection'],
		/** Initial navigation target, never persisted with the tab. */
		public readonly revealFile?: URI,
	) {
		super();
		// All changesets for this session share one review tab across groups.
		this.capabilities = EditorInputCapabilities.Singleton;
		this.resource = selection instanceof URI ? selection.with({ scheme: 'ash-session-changes' }) : SessionChangesEditorInput.resourceForSelection(selection);
	}
	public static resourceForSelection(selection: SessionsViewSelection): URI {
		return selection.kind === 'session'
			? URI.from({ scheme: 'ash-session-changes', path: `/${selection.active.session.sessionId}`, query: new URLSearchParams({ thread: selection.active.threadId }).toString() })
			: URI.from({ scheme: 'ash-session-changes', path: `/draft/${selection.session.untitledSessionId}` });
	}
	public get label(): string { return localize('sessions.changes.title', 'Changes'); }
	public getIcon(): typeof Lxicon.diffChanges { return Lxicon.diffChanges; }
	public getLabelExtraClasses(): readonly string[] { return ['ash-session-changes-editor-label', 'ash-editor-tab-optional-badge']; }
	public get sessionResource(): URI { return this.resource.with({ scheme: 'ash-session' }); }
}

/** Retarget the retained review and collapse copies saved by older layouts. */
export async function retargetSessionChangesEditors(
	selection: SessionsViewSelection,
	groups: readonly IEditorGroupView[],
	isCurrent: (group: IEditorGroupView) => boolean,
): Promise<boolean> {
	const replacement = new SessionChangesEditorInput(selection);
	const matches = (input: IResourceEditorInput) => extUri.isEqual(input.resource, replacement.resource);
	const reviews = groups.flatMap(group => group.inputs
		.filter(input => input.resource.scheme === replacement.resource.scheme)
		.map(input => ({ group, input })));
	if (!reviews.length) return groups.every(isCurrent);

	// Preserve the current thread's selection. Prefer a dedicated review group
	// so removing a copy beside Files leaves the user's split intact.
	const current = reviews.filter(({ input }) => matches(input));
	const candidates = current.length ? current : reviews;
	const owner = candidates.find(({ group }) => group.inputs.length === 1)
		?? candidates.find(({ group, input }) => group.activeInput === input) ?? candidates[0]!;
	if (!isCurrent(owner.group)) return false;
	try {
		if (!current.length) await owner.group.replaceEditor(owner.input, replacement);
		for (const review of reviews) {
			if (review === owner) continue;
			if (!isCurrent(owner.group) || !isCurrent(review.group)) return false;
			if (!owner.group.inputs.some(matches)) return false;
			if (!review.group.inputs.includes(review.input)) continue;
			if (!await review.group.closeEditor(review.input)) return false;
		}
	} catch (error) {
		if (!isCurrent(owner.group)) return false;
		throw error;
	}
	return isCurrent(owner.group);
}

editorFactoryRegistry.registerStaticEditorSerializer({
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
