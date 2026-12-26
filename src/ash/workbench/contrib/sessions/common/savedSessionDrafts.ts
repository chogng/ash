import type { IOpenAgentsWindowOptions } from '../../../../platform/native/common/nativeHost.js';
import type { ISessionComposerState } from '../../../services/sessions/common/session.js';

export type SessionDraftInput = NonNullable<IOpenAgentsWindowOptions['draft']>;
export type ISavedSessionDraftTarget = Pick<ISessionComposerState, 'workspace' | 'providerId' | 'projectId' | 'mode'>;

export function hasSessionDraftContent(input: SessionDraftInput): boolean {
	return input.text.trim().length > 0 || input.contexts.length > 0;
}
