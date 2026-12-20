import '../../../../../base/browser/ui/edgeFade.css';
import './media/dictationMicFeedback.css';
import { getWindow, h, WindowIntervalTimer } from '../../../../../base/browser/dom.js';
import { ActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnimationFrameScheduler } from '../../../../../base/browser/scheduler.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { autorunWithStore, observableFromEvent, type IObservable } from '../../../../../base/common/observable.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { ChatSpeechToTextState, IChatSpeechToTextService } from './chatSpeechToTextService.js';

function readDictationLevel(analyser: AnalyserNode, samples: Uint8Array<ArrayBuffer>): number {
	analyser.getByteTimeDomainData(samples);
	let sum = 0;
	for (const sample of samples) sum += (sample - 128) ** 2;
	return Math.sqrt(sum / samples.length) / 128;
}

const waveformWidth = 112;
const waveformHeight = 20;
const waveformPitch = 7;
const waveformStroke = 2;
const waveformSampleMs = 80;
const svgNamespace = 'http://www.w3.org/2000/svg';

/** A short history of input levels, owned by the recording toolbar slot. */
export class DictationWaveformViewItem extends ActionViewItem {
	constructor(
		action: IAction,
		@IChatSpeechToTextService private readonly speech: IChatSpeechToTextService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
	) { super(action); }

	override render(container: HTMLElement): void {
		container.classList.add('ash-chat-dictation-waveform');
		container.setAttribute('aria-hidden', 'true');
		const document = container.ownerDocument;
		const svg = document.createElementNS(svgNamespace, 'svg');
		svg.classList.add('ash-fade-horizontal');
		svg.setAttribute('width', String(waveformWidth));
		svg.setAttribute('height', String(waveformHeight));
		svg.setAttribute('viewBox', `0 0 ${waveformWidth} ${waveformHeight}`);
		const track = document.createElementNS(svgNamespace, 'g');
		const bars = Array.from({ length: waveformWidth / waveformPitch + 1 }, (_, index) => {
			const bar = document.createElementNS(svgNamespace, 'rect');
			bar.setAttribute('x', String(waveformPitch * (index + 0.5)));
			bar.setAttribute('width', String(waveformStroke));
			bar.setAttribute('rx', String(waveformStroke / 2));
			return bar;
		});
		const setHeight = (bar: SVGRectElement, height: number): void => {
			bar.setAttribute('y', String((waveformHeight - height) / 2));
			bar.setAttribute('height', String(height));
		};
		for (const bar of bars) setHeight(bar, waveformStroke);
		track.append(...bars);
		svg.append(track);
		container.append(svg);
		const window = getWindow(container);
		const analyser = observableFromEvent(container, this.speech.onDidChangeState, () => this.speech.analyserNode);
		const reducedMotion = observableFromEvent(container, this.accessibility.onDidChangeReducedMotion, () => this.accessibility.isMotionReduced());
		this._register(autorunWithStore((reader, store) => {
			const input = analyser.read(reader);
			if (reducedMotion.read(reader) || !input || typeof window.requestAnimationFrame !== 'function') return;
			const samples = new Uint8Array(Math.min(1024, input.fftSize));
			const heights = new Uint8Array(bars.length).fill(waveformStroke);
			let lastSample: number | undefined;
			const draw = (now: number): void => {
				lastSample ??= now - waveformSampleMs;
				const elapsed = now - lastSample;
				if (elapsed >= waveformSampleMs) {
					const steps = Math.min(bars.length, Math.floor(elapsed / waveformSampleMs));
					lastSample = now - elapsed % waveformSampleMs;
					const amplitude = readDictationLevel(input, samples);
					// Lift quiet speech above the noise floor while leaving room for louder peaks.
					const root = Math.sqrt(Math.max(0, (amplitude - 0.015) / 0.985));
					const level = 2 * root / (1 + root);
					const newest = waveformStroke + Math.round((waveformHeight - waveformStroke) * level);
					for (const [index, bar] of bars.entries()) {
						const height = index === bars.length - 1 ? newest : heights[index + steps] ?? waveformStroke;
						if (heights[index] === height) continue;
						heights[index] = height;
						setHeight(bar, height);
					}
				}
				// Move on every frame between audio samples, including when the input is quiet.
				track.style.transform = `translateX(${-(now - lastSample) / waveformSampleMs * waveformPitch}px)`;
				frame = window.requestAnimationFrame(draw);
			};
			let frame = window.requestAnimationFrame(draw);
			store.add(toDisposable(() => {
				window.cancelAnimationFrame(frame);
				track.style.removeProperty('transform');
				for (const bar of bars) setHeight(bar, waveformStroke);
			}));
		}));
	}

	override setTabbable(): void { }
}

/** The button owns the feedback, while the speech service owns the analyser. */
export function showDictationMicFeedback(button: HTMLElement, ownsRecording: IObservable<boolean>, speech: IChatSpeechToTextService, accessibility: IAccessibilityService): IDisposable {
	const recording = observableFromEvent(button, speech.onDidChangeState, () => speech.state === ChatSpeechToTextState.Recording);
	const reducedMotion = observableFromEvent(button, accessibility.onDidChangeReducedMotion, () => accessibility.isMotionReduced());
	return autorunWithStore((reader, store) => {
		if (!ownsRecording.read(reader) || !recording.read(reader)) return;
		button.classList.add('ash-dictation-recording');
		store.add(toDisposable(() => button.classList.remove('ash-dictation-recording')));
		const analyser = speech.analyserNode;
		if (reducedMotion.read(reader) || !analyser) return;

		const volume = h(button.ownerDocument, 'span', { className: 'ash-dictation-volume', attributes: { 'aria-hidden': 'true' } });
		button.append(volume);
		const samples = new Uint8Array(analyser.fftSize);
		let level = 0;
		let opacity = '';
		const animation = store.add(new AnimationFrameScheduler(getWindow(button), () => {
			const target = Math.min(1, readDictationLevel(analyser, samples) * 5);
			level += (target - level) * (target > level ? 0.4 : 0.15);
			const next = level.toFixed(2);
			if (next !== opacity) {
				volume.style.opacity = opacity = next;
			}
			animation.schedule();
		}));
		animation.schedule();
		store.add(toDisposable(() => volume.remove()));
	});
}

/** The menu and the introduction release their preview when hidden and reuse an active recording. */
export class DictationInputLevel extends Disposable {
	constructor(container: HTMLElement, speech: IChatSpeechToTextService, ownsRecording: IObservable<boolean>, deviceId: string | undefined, onError?: () => void) {
		super();
		const row = h(container.ownerDocument, 'div', { className: 'ash-dictation-level' });
		appendIcon(Lxicon.mic, row);
		const meter = h(container.ownerDocument, 'meter');
		meter.setAttribute('aria-label', localize({ bundle: 'ash', key: 'dictation.inputLevel' }, 'Microphone input level'));
		const track = h(container.ownerDocument, 'div', { className: 'ash-dictation-level-track' });
		const fill = h(container.ownerDocument, 'div', { className: 'ash-dictation-level-fill', attributes: { 'aria-hidden': 'true' } });
		track.append(meter, fill);
		row.append(track);
		this._register(toDisposable(() => row.remove()));
		container.append(row);
		const setLevel = (level: number): void => {
			if (meter.value === level) return;
			meter.value = level;
			fill.style.inlineSize = `${Math.round(level * 100)}%`;
		};

		// Configuration changes also fire speech state events. Only reopen capture when its source changes.
		const capture = observableFromEvent(container, speech.onDidChangeState, () => speech.isBusy ? speech.analyserNode : deviceId);
		const source = capture.map((value, reader) => typeof value === 'string' || ownsRecording.read(reader) ? value : undefined);
		this._register(autorunWithStore((reader, store) => {
			const input = source.read(reader);
			if (typeof input === 'string') {
				void this.previewLevel(row, setLevel, input, store.add(new DisposableStore()), onError);
			} else if (input) {
				this.showLevel(row, setLevel, input, store);
			}
		}));
	}

	private async previewLevel(row: HTMLElement, setLevel: (level: number) => void, deviceId: string, lifetime: DisposableStore, onError?: () => void): Promise<void> {
		const window = getWindow(row);
		try {
			const stream = await window.navigator.mediaDevices.getUserMedia({
				audio: { deviceId: deviceId ? { exact: deviceId } : undefined, channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
			});
			// The system can resolve a permission prompt after the menu has closed.
			const stopTracks = () => stream.getTracks().forEach(track => track.stop());
			if (lifetime.isDisposed) {
				stopTracks();
				return;
			}
			lifetime.add(toDisposable(stopTracks));
			const context = new window.AudioContext();
			lifetime.add(toDisposable(() => { void context.close().catch(() => undefined); }));
			const source = context.createMediaStreamSource(stream);
			const analyser = context.createAnalyser();
			analyser.fftSize = 256;
			analyser.smoothingTimeConstant = 0.5;
			source.connect(analyser);
			lifetime.add(toDisposable(() => source.disconnect()));
			await context.resume();
			if (!lifetime.isDisposed) this.showLevel(row, setLevel, analyser, lifetime);
		} catch {
			if (!lifetime.isDisposed) onError?.();
			lifetime.dispose();
		}
	}

	private showLevel(row: HTMLElement, setLevel: (level: number) => void, analyser: AnalyserNode, lifetime: DisposableStore): void {
		const bins = new Uint8Array(analyser.frequencyBinCount);
		const timer = lifetime.add(new WindowIntervalTimer(row));
		// The fill interpolates between samples, so the preview does not need to sample every frame.
		timer.cancelAndSet(() => {
			analyser.getByteFrequencyData(bins);
			let total = 0;
			for (const bin of bins) total += bin;
			setLevel(Math.min(100, Math.round(total * 100 / (bins.length * 128))) / 100);
		}, 50);
		lifetime.add(toDisposable(() => setLevel(0)));
	}
}
