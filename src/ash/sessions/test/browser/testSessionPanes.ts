import { Event } from '../../../base/common/event.js';
import { derived, type IReader } from '../../../base/common/observable.js';
import type { ISessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionsViewSelection } from '../../../workbench/services/sessions/browser/visibleSessions.js';

type Read = (reader?: IReader) => unknown;

/** Bind lightweight fixture selections to the same observables used by window consumers. */
export function testSessionPanes(input: { code?: Read; compact?: Read; reference?: ISessionsService['chatSelection']; visible?: Read; grid?: Read; }) {
	const grid = (reader: IReader) => input.grid?.(reader) as { activeSelection?: SessionsViewSelection; visibleSelections?: SessionsViewSelection[]; } | undefined;
	const selection = derived(reader => (grid(reader)?.activeSelection ?? input.code?.(reader)) as SessionsViewSelection | undefined);
	const compact = derived(reader => input.compact?.(reader) as SessionsViewSelection | undefined);
	const codePanes = derived(reader => {
		const values = input.visible ? input.visible(reader) as SessionsViewSelection[] : grid(reader)?.visibleSelections;
		return (values ?? []).map(value => ({ selection: derived(() => value) }));
	});
	return {
		_serviceBrand: undefined, codeHost: { selection }, compactPane: { selection: compact, reference: input.reference }, codePanes,
		onDidToggleSessionStickiness: Event.None, toggleSessionStickiness() { },
		async openChatVersion() { }, closeChatPane() { },
	} as unknown as Pick<ISessionsService, '_serviceBrand' | 'codeHost' | 'compactPane' | 'codePanes' | 'openChatVersion' | 'closeChatPane' | 'onDidToggleSessionStickiness' | 'toggleSessionStickiness'>;
}
