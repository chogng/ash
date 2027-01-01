import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { createMinutesOnEnd } from '../../../../workbench/contrib/call/browser/meetingMinutesOnEnd.js';
import { ILocalMeetingsService } from './meetings.js';

export function registerLocalMinutesOnEnd(accessor: ServicesAccessor): DisposableStore {
	const store = new DisposableStore();
	const local = accessor.get(ILocalMeetingsService);
	const run = createMinutesOnEnd(accessor, store);
	store.add(local.onDidEndMeeting(meeting => {
		if (!local.canSummarize || meeting.minutes || !meeting.segments.length) return;
		void run({
			disclosure: localize('meetings.minutes.localDisclosure', 'Ash sends the full transcript to the configured model and saves the minutes on this device.'),
			onDidChange: local.onDidChange,
			isCurrent() {
				const current = local.get(meeting.id);
				return current?.state === 'ended' && current.endedAt === meeting.endedAt;
			},
			prepare: () => ({
				title: meeting.title,
				generate: async signal => {
					if (local.get(meeting.id)?.minutes) return;
					await local.generateMinutes(meeting.id, meeting.segments[0].sequence, meeting.segments.at(-1)!.sequence, signal);
				},
			}),
		});
	}));
	return store;
}
