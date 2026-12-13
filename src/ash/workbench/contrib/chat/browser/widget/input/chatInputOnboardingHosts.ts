import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import type { IVoiceModeOnboardingService } from '../../../../agentsVoice/browser/voiceModeOnboarding.js';
import type { IDictationOnboardingService } from '../../speechToText/dictationOnboarding.js';
import type { ChatInputNoticeClaim } from './chatInputOnboarding.js';
import { ChatInputNoticeLane, type ChatInputNoticeHost } from './chatInputNoticeHost.js';
import type { IChatInputNoticeHubService } from './chatInputNoticeHub.js';

/** Releases the composer's notice and onboarding registrations together when its surface hides. */
export function registerChatInputOnboardingHosts(
	host: ChatInputNoticeHost,
	focusRoot: HTMLElement,
	voiceContainer: HTMLElement,
	dictationContainer: HTMLElement,
	focusInput: () => void,
	noticeHub: IChatInputNoticeHubService,
	voiceOnboarding: IVoiceModeOnboardingService,
	dictationOnboarding: IDictationOnboardingService,
): DisposableStore {
	const registrations = new DisposableStore();
	registrations.add(noticeHub.registerHost(host, focusRoot));
	const claimNotice: ChatInputNoticeClaim = options => host.occupy(ChatInputNoticeLane.Onboarding, options);
	registrations.add(voiceOnboarding.registerHost({ container: voiceContainer, focusRoot, focus: focusInput, claimNotice }));
	registrations.add(dictationOnboarding.registerHost({ container: dictationContainer, focusRoot, focus: focusInput, claimNotice }));
	return registrations;
}
