import { localize } from '../../../../nls.js';
import type { ChatDraftMedia, ChatDraftMediaItem } from '../../../services/chat/common/chatContextService.js';

export interface Area { x: number; y: number; width: number; height: number; }
export interface MediaAnchor {
	readonly area?: Area;
	readonly time?: number;
	readonly end?: number;
}

export function timestamp(time: number): string {
	const ms = Math.round(time * 1000);
	return [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60].map(n => String(n).padStart(2, '0')).join(':')
		+ (ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0') : '');
}

const maxCaptureBytes = 16 * 1024 * 1024;

function tooLarge(): Error {
	return new Error(localize('comments.mediaTooLarge', 'These clips or frames exceed 16 MB. Choose a shorter range or fewer comments.'));
}

function invalidRange(): Error {
	return new Error(localize('comments.mediaRange', 'This comment falls outside the available media. Check the time range.'));
}

/** PCM16 WAV, preserving stereo and clipping the exact requested sample interval. */
function clip(audio: AudioBuffer, start: number, end: number, remaining: number): ChatDraftMediaItem {
	const rate = audio.sampleRate;
	const first = Math.round(start * rate);
	const last = Math.min(audio.length, Math.round(end * rate));
	if (last <= first) throw invalidRange();
	const channels = Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, i) => audio.getChannelData(i));
	const stride = 2 * channels.length;
	const size = (last - first) * stride;
	if (size + 44 > remaining) throw tooLarge();
	const bytes = new Uint8Array(size + 44);
	const data = new DataView(bytes.buffer);
	const tag = (at: number, value: string) => bytes.set(new TextEncoder().encode(value), at);
	tag(0, 'RIFF');
	data.setUint32(4, size + 36, true);
	tag(8, 'WAVEfmt ');
	data.setUint32(16, 16, true);
	data.setUint16(20, 1, true);
	data.setUint16(22, channels.length, true);
	data.setUint32(24, rate, true);
	data.setUint32(28, rate * stride, true);
	data.setUint16(32, stride, true);
	data.setUint16(34, 16, true);
	tag(36, 'data');
	data.setUint32(40, size, true);
	let offset = 44;
	for (let i = first; i < last; i++) {
		for (const channel of channels) {
			const value = Math.max(-1, Math.min(1, channel[i]));
			data.setInt16(offset, Math.round(value * (value < 0 ? 32768 : 32767)), true);
			offset += 2;
		}
	}
	return { kind: 'audio', name: localize('comments.audioClip', 'Audio {0} – {1}', timestamp(first / rate), timestamp(last / rate)), bytes };
}

function videoFailure(): Error {
	return new Error(localize('comments.frameError', 'Could not extract the video frame. Check that the video can be played.'));
}

async function waitForVideo(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', start: () => void, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	const lifetime = new AbortController();
	try {
		await new Promise<void>((resolve, reject) => {
			const options = { signal: lifetime.signal };
			video.addEventListener(event, () => resolve(), options);
			video.addEventListener('error', () => reject(videoFailure()), options);
			signal.addEventListener('abort', () => reject(signal.reason), options);
			AbortSignal.timeout(15000).addEventListener('abort', () => reject(videoFailure()), options);
			start();
		});
	} finally { lifetime.abort(); }
}

async function frame(video: HTMLVideoElement, time: number, area?: Area): Promise<ChatDraftMediaItem> {
	const width = video.videoWidth;
	const height = video.videoHeight;
	const sourceWidth = width * (area?.width ?? 1);
	const sourceHeight = height * (area?.height ?? 1);
	const scale = Math.min(1, 1280 / Math.max(sourceWidth, sourceHeight));
	const canvas = video.ownerDocument.createElement('canvas');
	canvas.width = Math.max(1, Math.round(sourceWidth * scale));
	canvas.height = Math.max(1, Math.round(sourceHeight * scale));
	const context = canvas.getContext('2d');
	if (!context || !width || !height) throw videoFailure();
	context.drawImage(video, (area?.x ?? 0) * width, (area?.y ?? 0) * height, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
	const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', .9));
	if (!blob) throw videoFailure();
	const name = area ? localize('comments.frameDetail', 'Detail at {0}', timestamp(time)) : localize('comments.videoFrame', 'Frame at {0}', timestamp(time));
	return { kind: 'image', name, mimeType: 'image/jpeg', bytes: new Uint8Array(await blob.arrayBuffer()) };
}

/** Keep a reference to the original Blob. Seeking a private decoder never changes playback or follows a later preview. */
export function captureTimedComments(
	document: Document, blob: Blob, duration: number, anchors: readonly MediaAnchor[], video: boolean, includeAudio: boolean,
): ChatDraftMedia {
	return {
		kinds: video ? includeAudio ? ['image', 'audio'] : ['image'] : ['audio'],
		async capture(signal) {
			signal.throwIfAborted();
			if (!Number.isFinite(duration) || duration <= 0 || !anchors.length) throw invalidRange();
			const items: ChatDraftMediaItem[] = [];
			let remaining = maxCaptureBytes;
			const add = (item: ChatDraftMediaItem) => {
				signal.throwIfAborted();
				remaining -= item.bytes.byteLength;
				if (remaining < 0) throw tooLarge();
				items.push(item);
			};
			const decoder = video ? document.createElement('video') : undefined;
			const url = decoder && URL.createObjectURL(blob);
			try {
				if (decoder && url) {
					decoder.muted = true;
					decoder.preload = 'auto';
					await waitForVideo(decoder, 'loadeddata', () => { decoder.src = url; }, signal);
				}
				let audio: AudioBuffer | undefined;
				if (!video || includeAudio) {
					signal.throwIfAborted();
					try {
						const bytes = await blob.arrayBuffer();
						signal.throwIfAborted();
						audio = await new OfflineAudioContext(2, 1, 24000).decodeAudioData(bytes);
					} catch {
						signal.throwIfAborted();
						throw new Error(localize('comments.audioError', 'Could not read the audio track. Check the audio format or exclude the video soundtrack.'));
					}
				}
				for (const { time, end, area } of anchors) {
					signal.throwIfAborted();
					if (time === undefined || time < 0 || time > duration || end !== undefined && (end <= time || end > duration)) throw invalidRange();
					if (decoder) {
						const middle = end === undefined ? time : (time + end) / 2;
						const times = end === undefined ? [Math.max(0, time - .5), time, Math.min(duration, time + .5)]
							: [time, middle, end - Math.min(1 / 30, (end - time) / 4)];
						for (const at of new Set(times)) {
							const seek = Math.min(at, Math.max(0, duration - .001));
							if (decoder.currentTime !== seek) await waitForVideo(decoder, 'seeked', () => { decoder.currentTime = seek; }, signal);
							add(await frame(decoder, at));
							// The user marked the frame at the start, even when an end time was added later.
							if (at === time && area?.width && area.height) add(await frame(decoder, at, area));
						}
					}
					if (audio) {
						const start = end === undefined ? Math.max(0, time - 5) : time;
						const stop = end ?? Math.min(duration, time + 5);
						add(clip(audio, start, stop, remaining));
					}
				}
				return items;
			} finally {
				if (decoder && url) {
					decoder.removeAttribute('src');
					decoder.load();
					URL.revokeObjectURL(url);
				}
			}
		},
	};
}
