import { cancelOnDispose, type CancellationToken, CancellationTokenSource, withAbortSignal } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import type { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ICallService, isMeetingHost, type MeetingReference } from '../../../../platform/call/common/callService.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IChannelService } from '../../../../platform/collab/common/channelService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { meetingChannelRole, meetingMinutesOptions, MeetingMinutesSettings, type MinutesGeneration } from '../common/meetingMinutes.js';

interface MinutesJob {
	readonly title: string;
	generate(signal: AbortSignal): Promise<void>;
}

interface MinutesSource {
	readonly disclosure: string;
	readonly onDidChange: Event<void>;
	isCurrent(): boolean;
	prepare(token: CancellationToken): MinutesJob | undefined | Promise<MinutesJob | undefined>;
}

/** Only a live end event can initiate generation. History and storage sync never trigger it. */
export function createMinutesOnEnd(accessor: ServicesAccessor, store: DisposableStore) {
	const lifetime = cancelOnDispose(store);
	const calls = accessor.getOptional(ICallService);
	const config = accessor.get(IConfigurationService);
	const dialogs = accessor.get(IDialogService);
	const progress = accessor.get(IProgressService);
	const notifications = accessor.get(INotificationService);

	return async (source: MinutesSource): Promise<void> => {
		const mode = config.getValue<MinutesGeneration>(MeetingMinutesSettings.generation) ?? 'ask';
		if (mode === 'manual' || config.getValue<boolean>(ChatAIDisabledSettingId) || calls?.canStart === false || !source.isCurrent()) return;
		using operation = new CancellationTokenSource(lifetime);
		using watch = config.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatAIDisabledSettingId) && config.getValue<boolean>(ChatAIDisabledSettingId)) operation.cancel();
		});
		using access = source.onDidChange(() => {
			if (!source.isCurrent()) operation.cancel();
		});
		try {
			const job = await source.prepare(operation.token);
			if (!job || operation.token.isCancellationRequested) return;
			if (mode !== 'automatic') {
				const result = await dialogs.confirm({
					message: localize('meetings.minutes.confirm', 'Generate AI minutes for “{0}”?', job.title),
					detail: source.disclosure,
					primaryButton: localize('meeting.generate', 'Generate minutes'),
					cancelButton: localize('meetings.minutes.later', 'Not now'),
					token: operation.token,
				});
				if (!result.confirmed) return;
			}
			if (operation.token.isCancellationRequested || !source.isCurrent()) return;
			await progress.withProgress({
				location: ProgressLocation.Notification, cancellable: true,
				title: localize('meetings.minutes.generating', 'Generating minutes for “{0}”…', job.title),
			}, () => withAbortSignal(operation.token, job.generate), () => operation.cancel());
		} catch (error) {
			if (!operation.token.isCancellationRequested && !isCancellationError(error)) {
				notifications.error(localize('meetings.minutes.failed', 'Ash could not generate minutes. Open the meeting to retry or select a shorter range.'));
			}
		}
	};
}

export function registerChannelMinutesOnEnd(accessor: ServicesAccessor): DisposableStore {
	const store = new DisposableStore();
	const calls = accessor.getOptional(ICallService);
	const channels = accessor.getOptional(IChannelService);
	if (!calls?.onDidEndMeeting || !channels) return store;
	const config = accessor.get(IConfigurationService);
	const run = createMinutesOnEnd(accessor, store);
	store.add(calls.onDidEndMeeting(({ channelId, meetingId }) => {
		const space = channels.space;
		if (!space) return;
		const ref = { channelId, meetingId, serverUrl: space.serverUrl, memberId: space.memberId, spaceId: space.id };
		void run({
			disclosure: localize('meetings.minutes.channelDisclosure', 'Ash sends the full transcript to the configured model. Authorized participants can read the saved minutes.'),
			onDidChange: channels.onDidChange,
			isCurrent: () => meetingChannelRole(channels, ref) !== undefined,
			prepare: token => channelJob(ref, token),
		});
	}));
	return store;

	async function channelJob(ref: MeetingReference, token: CancellationToken) {
		if (!calls?.meetingHistory || !calls.summarizeMeeting) return;
		const { serverUrl, spaceId, channelId, meetingId, memberId } = ref;
		const query = { serverUrl, spaceId, channelId, meetingId };
		let fromSequence = 0;
		let throughSequence = 0;
		while (!token.isCancellationRequested) {
			const page = await calls.meetingHistory({ ...query, before: 0, after: throughSequence });
			const info = page.meetings[0];
			if (info?.id !== meetingId || !isMeetingHost(info, memberId) || !info.canRead || info.state !== 'ended'
				|| page.readerId !== memberId || page.permissions?.minutes === false || page.minutes) return;
			const last = page.segments.at(-1);
			if (!last || last.sequence <= throughSequence) return;
			if (!fromSequence) fromSequence = page.segments[0].sequence;
			throughSequence = last.sequence;
			if (!page.hasMore) {
				return {
					title: info.title,
					generate: async (signal: AbortSignal) => {
						await calls.summarizeMeeting!({ ...query, fromSequence, throughSequence, expectedVersion: 0, options: meetingMinutesOptions(config) }, signal);
					},
				};
			}
		}
	}
}
