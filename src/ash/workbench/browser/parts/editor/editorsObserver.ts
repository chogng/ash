import { Disposable } from '../../../../base/common/lifecycle.js';
import type { IEditorInstanceIdentifier, EditorInstanceId } from '../../../common/editor.js';
import type { IEditorPartChangeEvent, IEditorStateSource } from '../../../services/editor/common/editorGroupsService.js';

/** Tracks activation order across the editor groups of one editor part. */
export class EditorsObserver extends Disposable {
	private readonly recentIds: EditorInstanceId[] = [];

	constructor(private readonly source: IEditorStateSource) {
		super();
		this._register(source.onDidChangeEditors(event => this.onEditorChange(event)));
	}

	get editors(): readonly IEditorInstanceIdentifier[] {
		const editorsById = this.openEditorsById();
		return Object.freeze(this.recentIds.flatMap(id => {
			const entry = editorsById.get(id);
			if (!entry) return [];
			const { groupId, instanceId, paneId, editor } = entry;
			return [Object.freeze({ groupId, instanceId, paneId, editor })];
		}));
	}

	private onEditorChange(event: IEditorPartChangeEvent): void {
		if (event.kind === 'groupChanged') {
			if (event.event.kind === 'activeEditorChanged' && event.event.editor) {
				this.touch(event.event.instanceId);
			} else if (event.event.kind === 'editorClosed') {
				this.pruneClosedEditors();
			}
		} else if (event.kind === 'activeGroupChanged') {
			const group = this.source.getEditorState().groups.find(candidate => candidate.id === event.groupId);
			if (group?.activeEditorInstanceId) this.touch(group.activeEditorInstanceId);
		} else if (event.kind === 'groupRemoved') {
			this.pruneClosedEditors();
		}
	}

	private touch(id: EditorInstanceId): void {
		const index = this.recentIds.indexOf(id);
		if (index >= 0) this.recentIds.splice(index, 1);
		this.recentIds.unshift(id);
	}

	private pruneClosedEditors(): void {
		const openIds = new Set(this.source.getEditorState().groups.flatMap(group => group.editors.map(editor => editor.instanceId)));
		for (let index = this.recentIds.length - 1; index >= 0; index -= 1) {
			if (!openIds.has(this.recentIds[index]!)) this.recentIds.splice(index, 1);
		}
	}

	private openEditorsById() {
		return new Map(this.source.getEditorState().groups.flatMap(group => group.editors)
			.map(editor => [editor.instanceId, editor] as const));
	}
}
