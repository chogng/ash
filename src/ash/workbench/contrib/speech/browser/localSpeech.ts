import { mainWindow } from '../../../../base/browser/window.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { canceled } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { TextToSpeechStatus, type ITextToSpeechEvent, type ITextToSpeechSession } from '../common/speechService.js';

/** Only an explicitly selected, on-device voice may receive the reply. */
export function createLocalSpeechSession(
	synthesis: Pick<SpeechSynthesis, 'getVoices' | 'speak' | 'cancel' | 'speaking' | 'pending'>,
	language: string, token: CancellationToken, lifetime: DisposableStore,
): ITextToSpeechSession {
	const voices = synthesis.getVoices().filter(voice => voice.localService);
	const voice = voices.find(candidate => candidate.lang === language)
		?? voices.find(candidate => candidate.lang.split('-')[0] === language.split('-')[0])
		?? voices.find(candidate => candidate.default) ?? voices[0];
	if (!voice) throw new Error(localize('speech.noLocalVoice', 'No local voice is available. Install a voice in system settings and try again.'));
	const events = lifetime.add(new Emitter<ITextToSpeechEvent>());
	return {
		onDidChange: events.event,
		async synthesize(text) {
			if (token.isCancellationRequested) throw canceled();
			// cancel() affects the window queue. Never take over another reader's speech.
			if (synthesis.speaking || synthesis.pending) throw new Error(localize('speech.synthesisBusy', 'Speech synthesis is already in progress.'));
			const utterance = new mainWindow.SpeechSynthesisUtterance(text);
			utterance.voice = voice;
			utterance.lang = voice.lang;
			await new Promise<void>((resolve, reject) => {
				const cancellation = token.onCancellationRequested(() => {
					cleanup();
					synthesis.cancel();
					reject(canceled());
				});
				function cleanup() {
					cancellation.dispose();
					utterance.onstart = utterance.onend = utterance.onerror = null;
				}
				utterance.onstart = () => events.fire({ status: TextToSpeechStatus.Started });
				utterance.onend = () => {
					cleanup();
					events.fire({ status: TextToSpeechStatus.Stopped });
					resolve();
				};
				utterance.onerror = () => {
					cleanup();
					events.fire({ status: TextToSpeechStatus.Error });
					reject(new Error(localize('speech.synthesisFailed', 'Speech synthesis failed.')));
				};
				try { synthesis.speak(utterance); }
				catch (error) { cleanup(); reject(error); }
			});
		},
	};
}
