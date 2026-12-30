import type { IObservable } from '../../../../base/common/observable.js';
import type { DiffEditorViewMode } from '../../../../editor/common/config/editorOptions.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export const IDiffEditorOptionsService = createServiceIdentifier<IDiffEditorOptionsService>('diffEditorOptionsService');

export const SESSIONS_DIFF_VIEW_MODE = 'sessions.diffEditor.viewMode';
export const SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING = 'sessions.diffEditor.wordWrap';
export const SESSIONS_EDITOR_WORD_WRAP_SETTING = 'sessions.editor.wordWrap';

export type SessionsWordWrap = 'off' | 'on' | 'inherit';

/** Earlier Agents Window profiles store the wrap preferences as booleans. */
export function sessionsWordWrap(value: unknown): SessionsWordWrap {
	if (value === 'inherit') return 'inherit';
	return value === true || value === 'on' ? 'on' : 'off';
}

export interface IDiffEditorOptionsService {
	readonly _serviceBrand: undefined;
	readonly viewMode: IObservable<DiffEditorViewMode>;
	readonly renderSideBySide: IObservable<boolean>;
	readonly diffEditorWordWrap: IObservable<SessionsWordWrap>;
	readonly editorWordWrap: IObservable<SessionsWordWrap>;
	setViewMode(mode: DiffEditorViewMode): Promise<void>;
	toggleRenderSideBySide(): Promise<void>;
	setDiffEditorWordWrap(wordWrap: SessionsWordWrap): Promise<void>;
	setEditorWordWrap(wordWrap: SessionsWordWrap): Promise<void>;
}
