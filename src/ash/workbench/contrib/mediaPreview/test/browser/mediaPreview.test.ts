import { readMediaComments } from '../../browser/mediaComments.js';
import { createEmptyTestLanguagePacks } from '../../../../services/localization/test/common/localizationTestUtils.js';
import { ExtensionResourceLoaderService } from '../../../../../platform/extensionResourceLoader/browser/extensionResourceLoaderService.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'mocha';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { installEditorTestDom } from '../../../../../editor/test/browser/editorTestGlobals.js';
import { resetNlsResolver, setNlsMessages } from '../../../../../nls.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { FileKind, IFileService, type IFileChangeEvent, FileSystemProviderCapabilities, createFileSystemProviderError, FileSystemProviderErrorCode } from '../../../../../platform/files/common/files.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { EditorPanes, getBuiltinEditorPaneFactory } from '../../../../browser/editor.js';
import { EditorPaneMatch } from '../../../../browser/parts/editor/editorPane.js';
import { AppServerExtensionService } from '../../../../services/extensions/browser/appServerExtensionService.js';
import { AdapterManager } from '../../../debug/browser/debugAdapterManager.js';
import { productLanguagePackCatalogs } from '../../../../services/localization/common/localizationCatalogs.js';
import { MediaPreview } from '../../browser/mediaPreview.js';
import { AUDIO_PREVIEW_EDITOR_ID, VIDEO_PREVIEW_EDITOR_ID, PLAYBACK_PREVIEW_MAX_BYTES } from '../../common/mediaPreview.js';
import { createTestFileService, registerTestComponentServices } from '../../../../test/common/testEditorServices.js';
import '../../browser/mediaPreview.contribution.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ImagePreviewEditorInput } from '../../browser/imagePreviewEditorInput.js';
import { MediaPlayerEditorInput } from '../../browser/mediaPlayerEditorInput.js';
import { EditorInputSerializers } from '../../../../services/editor/common/editorInputSerializer.js';

for (const kind of ['image', 'audio', 'video'] as const) {
	test(`${kind} input preserves resource metadata, copies identity and restores its concrete type`, () => {
		const source: IResourceEditorInput = {
			resource: URI.parse(`git:/asset.${kind}`), preferredResource: URI.file(`/project/asset.${kind}`),
			label: 'Revision', initialBytes: new Uint8Array([0, 255, 128]), contentType: `${kind}/test`,
			getIcon: () => ({ id: 'file' }), canMove: () => 'Transfer blocked',
		};
		using input = kind === 'image' ? new ImagePreviewEditorInput(source) : new MediaPlayerEditorInput(kind, source);
		using copy = input.copy();
		assert.notEqual(copy, input);
		assert.equal(copy.matches(input), true);
		assert.equal(copy.initialBytes, source.initialBytes);
		assert.equal(copy.canMove(1, 2), 'Transfer blocked');
		assert.equal(input.readOnly, true);
		assert.equal(input.label, 'Revision');
		const untyped = input.toUntyped();
		assert.equal(untyped.editorId, undefined);
		assert.equal(untyped.readOnly, undefined);
		assert.equal(untyped.canMove?.(1, 2), 'Transfer blocked');
		const serialized = EditorInputSerializers.serialize(input);
		assert.equal(serialized.typeId, kind === 'image' ? ImagePreviewEditorInput.ID : MediaPlayerEditorInput.typeId);
		const restored = EditorInputSerializers.deserialize(JSON.parse(JSON.stringify(serialized)));
		assert.ok(restored instanceof (kind === 'image' ? ImagePreviewEditorInput : MediaPlayerEditorInput));
		assert.equal(input.matches(restored), true);
		assert.equal(restored.preferredResource?.toString(), source.preferredResource!.toString());
		assert.deepEqual(restored.initialBytes, source.initialBytes);
		assert.deepEqual(restored.getIcon?.(), { id: 'file' });
		assert.equal(restored.toUntyped?.().readOnly, undefined);
		assert.deepEqual(input.rename(URI.file('/renamed.txt')), { resource: URI.file('/renamed.txt') });
		restored.dispose();
	});
}

test('Media input identity distinguishes player kind and validates persisted kind', () => {
	const resource = URI.file('/media/asset');
	using audio = new MediaPlayerEditorInput('audio', { resource, readOnly: true });
	using video = new MediaPlayerEditorInput('video', { resource });
	assert.equal(audio.matches(video), false);
	assert.equal(audio.matches({ resource }), false);
	assert.equal(audio.toUntyped().readOnly, true);
	assert.throws(() => EditorInputSerializers.deserialize({ typeId: MediaPlayerEditorInput.typeId, value: { kind: 'image' } }), /kind/);
	assert.throws(() => EditorInputSerializers.deserialize({ typeId: MediaPlayerEditorInput.typeId, value: { kind: 'audio', source: {} } }), /serialized media resource/);
});

test('Built-in media declarations activate from the package catalog, localize, refresh and revoke', async () => {
	const manifestJson = await readFile('extensions/media-preview/package.json', 'utf8');
	const descriptor = {
		id: 'ash.media-preview', name: 'media-preview', publisher: 'ash', version: '1.0.0', displayName: 'Media Preview', sourceKind: 'builtIn' as const,
		manifestJson, manifestSha256: `sha256:${createHash('sha256').update(manifestJson).digest('hex')}`, packageSha256: `sha256:${'b'.repeat(64)}`,
	};
	let included = true;
	let sourceKind: 'builtIn' | 'user' = 'builtIn';
	let fail = false;
	let generation = 1;

	using adapters = new AdapterManager();
	using service = new AppServerExtensionService({
		api: {
			_serviceBrand: undefined,
			list: async () => ({ generation, extensions: included ? [{ ...descriptor, sourceKind }] : [], diagnostics: [] }),
			resources: new ExtensionResourceLoaderService(async request => {
				assert.equal(request.extensionId, descriptor.id);
				assert.equal(request.generation, generation);
				if (fail) { throw new Error('Editor labels unavailable'); }
				return readFile('extensions/media-preview/' + request.path);
			}),
		},

	}, createEmptyTestLanguagePacks(), adapters);
	try {
		await service.start();
		const choices = ['PRODUCT.PNG', 'song.mp3', 'song.wav', 'song.ogg', 'movie.mp4', 'movie.webm'].map(name => EditorPanes.getEditorPane({ resource: URI.file('/media/' + name) })?.id);
		assert.deepEqual(choices, ['ash.imagePreview', AUDIO_PREVIEW_EDITOR_ID, AUDIO_PREVIEW_EDITOR_ID, AUDIO_PREVIEW_EDITOR_ID, VIDEO_PREVIEW_EDITOR_ID, VIDEO_PREVIEW_EDITOR_ID]);
		for (const [path, type] of [['/asset.png', ImagePreviewEditorInput], ['/song.wav', MediaPlayerEditorInput], ['/movie.webm', MediaPlayerEditorInput]] as const) {
			const raw = { resource: URI.file(path) };
			const declaration = EditorPanes.getEditorPane(raw)!;
			const normalized = declaration.createInput!(raw);
			assert.ok(normalized instanceof type);
			assert.equal(declaration.createInput!(normalized), normalized);
			normalized.dispose();
		}
		assert.equal(EditorPanes.getEditorPane({ resource: URI.file('/asset'), contentType: 'image/webp; charset=binary' })?.id, 'ash.imagePreview');
		assert.equal(EditorPanes.getEditorPane({ resource: URI.file('/asset'), contentType: 'audio/wav' })?.canOpen({ resource: URI.file('/asset'), contentType: 'audio/wav' }), EditorPaneMatch.Default);
		assert.equal(EditorPanes.getEditorPanesForInput({ resource: URI.file('/source.rs') }).some(pane => pane.id === AUDIO_PREVIEW_EDITOR_ID), false);
		const oldAudio = EditorPanes.getEditorPane({ resource: URI.file('/song.mp3') });
		generation++;
		fail = true;
		await assert.rejects(service.reload(), /Editor labels unavailable/);
		assert.equal(EditorPanes.getEditorPane({ resource: URI.file('/song.mp3') }), oldAudio);
		fail = false;
		setNlsMessages('zh-CN', productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!.bundles);
		await service.reload();
		assert.equal(EditorPanes.getEditorPane({ resource: URI.file('/movie.mp4') })?.name, '视频预览');
		sourceKind = 'user';
		generation++;
		await service.reload();
		assert.equal(EditorPanes.getEditorPanes().some(pane => pane.id === AUDIO_PREVIEW_EDITOR_ID), false);
		assert.equal(EditorPanes.getEditorPane({ resource: URI.file('/media/product.gif') })?.id, 'ash.imagePreview');
		included = false;
		generation++;
		await service.reload();
		assert.equal(EditorPanes.getEditorPanes().some(pane => pane.id === AUDIO_PREVIEW_EDITOR_ID), false);
	} finally {
		resetNlsResolver();
	}
});

class MediaFixture extends Disposable {
	public readonly browser = new JSDOM('<!doctype html><body></body>');
	public readonly kind: 'audio' | 'video';
	public readonly changes = this._register(new Emitter<IFileChangeEvent>());
	public readonly services = this._register(new InstantiationService());
	public readonly configuration: InMemoryConfigurationService;
	public readonly revoked: string[] = [];
	public readonly operations: string[] = [];
	public readonly preview: MediaPreview;
	public readonly opened: IResourceEditorInput[] = [];
	public readonly saved: Uint8Array[] = [];
	public read = async (): Promise<Uint8Array> => new Uint8Array([1, 2, 3]);
	public pauseCount = 0;
	public playing = false;
	public metadataReady = false;
	public get player(): HTMLMediaElement { return this.browser.window.document.querySelector(this.kind)!; }

	constructor(kind: 'audio' | 'video' = 'audio') {
		super();
		this.kind = kind;
		const originalRevoke = URL.revokeObjectURL;
		this._register(toDisposable(() => { this.browser.window.close(); URL.revokeObjectURL = originalRevoke; resetNlsResolver(); }));
		this._register(installEditorTestDom(this.browser, ['Node', 'Element', 'HTMLElement']));
		URL.revokeObjectURL = url => { this.operations.push('revoke'); this.revoked.push(url); originalRevoke(url); };
		const unexpected = async (): Promise<never> => { throw new Error('Unexpected file operation'); };
		this.services.registerSingleton(IFileService, () => createTestFileService({
			capabilities: FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.FileFolderCopy,
			onDidChangeCapabilities: Event.None,
			watch: (): IDisposable => Disposable.None,

			onDidChangeFiles: this.changes.event,
			readFile: async target => ({ resource: target, bytes: await this.read(), revision: 'media' }),
			stat: async target => ({ resource: target, kind: FileKind.File, sizeBytes: 3, readonly: true, modifiedAtMillis: undefined }), readDirectory: unexpected,
			writeFile: async (target, bytes) => {
				this.saved.push(bytes.slice());
				return { stat: { resource: target, kind: FileKind.File, sizeBytes: bytes.length, readonly: false, modifiedAtMillis: undefined }, revision: 'saved' };
			},
			createFile: unexpected, createDirectory: unexpected, copy: unexpected, rename: unexpected, delete: unexpected,
		}));
		registerTestComponentServices(this.services, this.browser.window.document);
		this.services.registerInstance(IEditorService, {
			_serviceBrand: undefined,
			onDidActiveEditorChange: Event.None, onDidVisibleEditorsChange: Event.None,
			activeEditor: undefined, activeEditorPane: undefined, visibleEditors: [], visibleEditorPanes: [],
			openEditor: async input => { this.opened.push(input); }, focusActiveEditor: () => { },
			save: unexpected, saveAll: unexpected,
		});
		this.configuration = this._register(new InMemoryConfigurationService());
		this.services.registerInstance(IConfigurationService, this.configuration);
		this.services.registerInstance(IContextKeyService, this._register(new ContextKeyService()));
		this.services.registerInstance(IAccessibleViewService, { _serviceBrand: undefined, show: () => false, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp: () => { }, ...toDisposable(() => { }) });
		const id = kind === 'audio' ? AUDIO_PREVIEW_EDITOR_ID : VIDEO_PREVIEW_EDITOR_ID;
		this.preview = this._register(getBuiltinEditorPaneFactory('ash.media-preview', id)!.create({ instantiationService: this.services }, kind === 'audio' ? 'Audio preview' : 'Video preview') as MediaPreview);
		this.preview.create(this.browser.window.document.body);
		const mediaPrototype = this.browser.window.HTMLMediaElement.prototype;
		const fixture = this;
		Object.defineProperties(mediaPrototype, { paused: { get: () => !this.playing }, duration: { get: () => 2 }, readyState: { get: () => this.metadataReady ? 1 : 0 } });
		mediaPrototype.play = async () => { this.playing = true; };
		mediaPrototype.pause = () => { this.operations.push('pause'); this.pauseCount++; this.playing = false; };
		mediaPrototype.load = function (this: HTMLMediaElement): void { fixture.operations.push(this.hasAttribute('src') ? 'load-with-source' : 'load-cleared'); };
	}
}

test('Media comments validate times, regions, identities and message bodies before display', () => {
	const id = '92efe9e1-35c3-4470-bb3a-83e949bd1363';
	const thread = { messages: [{ id, body: 'Fade out', createdAt: 100 }] };
	const anchor = { id, thread, time: 1.2, end: 1.8 };
	const area = { x: .1, y: .45, width: .6, height: .3 };
	assert.deepEqual(readMediaComments(JSON.stringify([anchor]), true), [anchor]);
	assert.deepEqual(readMediaComments(JSON.stringify([{ id, thread, area }]), false), [{ id, thread, area }]);
	for (const invalid of [[anchor, anchor], [{ ...anchor, end: 1 }], [{ ...anchor, time: -1 }],
	[{ ...anchor, area: { ...area, width: 2 } }], [{ ...anchor, thread: { messages: [] } }]]) {
		assert.equal(readMediaComments(JSON.stringify(invalid), true), undefined);
	}
	assert.equal(readMediaComments(JSON.stringify([anchor]), false), undefined);
});

test('Audio and video admit inline bytes at the limit and reject an extra byte without a new source', async () => {
	const oversize = new Uint8Array(PLAYBACK_PREVIEW_MAX_BYTES + 1);
	for (const [kind, name] of [['audio', 'song.wav'], ['video', 'clip.webm']] as const) {
		using fixture = new MediaFixture(kind);
		const resource = URI.file(`/media/${name}`);
		await fixture.preview.setInput({ resource, initialBytes: oversize.subarray(0, PLAYBACK_PREVIEW_MAX_BYTES) }, new AbortController().signal);
		const acceptedUrl = fixture.player.getAttribute('src');
		assert.ok(acceptedUrl?.startsWith('blob:'));
		await fixture.preview.setInput({ resource, initialBytes: oversize }, new AbortController().signal);
		assert.deepEqual(fixture.revoked, [acceptedUrl]);
		assert.equal(fixture.player.hasAttribute('src'), false);
		assert.match(fixture.preview.getAccessibleContent(), /The file exceeds the preview limit of 32 MiB/);
	}
});

test('Media view state waits for metadata, clamps the seek and rejects invalid persisted values', async () => {
	for (const kind of ['audio', 'video'] as const) {
		using fixture = new MediaFixture(kind);
		await fixture.preview.setInput({ resource: URI.file('/media/sample') }, new AbortController().signal);
		const state = { currentTime: 0.75, volume: 0.4, muted: true, playbackRate: 1.5 };
		fixture.preview.restoreViewState(state);
		assert.equal(fixture.player.currentTime, 0);
		assert.deepEqual(fixture.preview.saveViewState(), state);
		fixture.metadataReady = true;
		fixture.player.dispatchEvent(new fixture.browser.window.Event('loadedmetadata'));
		assert.deepEqual(fixture.preview.saveViewState(), state);
		for (const invalid of [null, {}, { ...state, currentTime: Infinity }, { ...state, volume: 2 }, { ...state, playbackRate: 100 }, { ...state, muted: 'true' }]) {
			fixture.preview.restoreViewState(invalid);
			assert.deepEqual(fixture.preview.saveViewState(), state);
		}
		fixture.preview.restoreViewState({ ...state, currentTime: 100 });
		assert.equal(fixture.player.currentTime, 2);
	}
});

test('Media reload and retry retain playback position while a superseded player cannot restore it', async () => {
	using fixture = new MediaFixture();
	const resource = URI.file('/song.wav');
	await fixture.preview.setInput({ resource }, new AbortController().signal);
	fixture.metadataReady = true;
	const state = { currentTime: 0.8, volume: 0.3, muted: false, playbackRate: 1.25 };
	fixture.preview.restoreViewState(state);
	const oldPlayer = fixture.player;
	fixture.read = async () => { throw new Error('Temporarily unavailable'); };
	fixture.changes.fire({ resources: [resource] });
	await setImmediate();
	assert.deepEqual(fixture.preview.saveViewState(), state);
	fixture.metadataReady = false;
	fixture.read = async () => new Uint8Array([1]);
	await fixture.preview.setInput({ resource }, new AbortController().signal);
	oldPlayer.dispatchEvent(new fixture.browser.window.Event('loadedmetadata'));
	assert.equal(fixture.player.currentTime, 0);
	fixture.metadataReady = true;
	fixture.player.dispatchEvent(new fixture.browser.window.Event('loadedmetadata'));
	assert.deepEqual(fixture.preview.saveViewState(), state);
	await fixture.preview.setInput({ resource: URI.file('/another.wav') }, new AbortController().signal);
	assert.equal(fixture.player.currentTime, 0);
});

test('Audio and video Save As copy exact bytes and retain revision-backed content', async () => {
	for (const kind of ['audio', 'video'] as const) {
		using fixture = new MediaFixture(kind);
		const resource = URI.file(`/media/original.${kind === 'audio' ? 'wav' : 'webm'}`);
		await fixture.preview.setInput({ resource }, new AbortController().signal);
		await fixture.preview.saveAs(resource);
		assert.deepEqual(fixture.saved, []);
		await fixture.preview.saveAs(URI.file('/media/copy.bin'));
		assert.deepEqual(fixture.saved, [new Uint8Array([1, 2, 3])]);
		const initialBytes = new Uint8Array([0, 128, 255, 42]);
		fixture.read = async () => { throw new Error('No provider for the revision'); };
		await fixture.preview.setInput({ resource: URI.parse('git:/media.webm'), initialBytes }, new AbortController().signal);
		await fixture.preview.saveAs(URI.file('/media/revision.webm'));
		assert.deepEqual(fixture.saved.at(-1), initialBytes);
	}
});

test('Git LFS media opens as read-only text without allocating a playback URL', async () => {
	for (const kind of ['audio', 'video'] as const) {
		using fixture = new MediaFixture(kind);
		const pointer = 'version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 123\n';
		await fixture.preview.setInput({ resource: URI.parse('git:/media.webm'), initialBytes: new TextEncoder().encode(pointer) }, new AbortController().signal);
		assert.match(fixture.preview.getAccessibleContent(), /Git LFS pointer/);
		assert.equal(fixture.player.hasAttribute('src'), false);
		Array.from(fixture.browser.window.document.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Open as read-only text')!.click();
		await setImmediate();
		assert.equal(fixture.opened[0]?.initialText, pointer);
		assert.equal(fixture.opened[0]?.readOnly, true);
	}
});

test('Audio and video use the registered renderer, keyboard playback and stop before releasing their URLs', async () => {
	for (const kind of ['audio', 'video'] as const) {
		using fixture = new MediaFixture(kind);
		await fixture.preview.setInput({ resource: URI.file('/media/sample'), label: 'Sample' }, new AbortController().signal);
		const url = fixture.player.src;
		assert.deepEqual([fixture.player.controls, fixture.player.autoplay, fixture.player.preload], [true, false, 'metadata']);
		fixture.preview.focus();
		assert.equal(fixture.browser.window.document.activeElement, fixture.player);
		fixture.browser.window.document.querySelector('.ash-media-preview')!.dispatchEvent(new fixture.browser.window.KeyboardEvent('keydown', { key: ' ', bubbles: true }));
		assert.equal(fixture.playing, true);
		assert.match(fixture.preview.getAccessibleContent(), /Sample[\s\S]*3 bytes[\s\S]*2 seconds[\s\S]*Playing/);
		fixture.preview.setVisible(false);
		assert.equal(fixture.playing, false);
		fixture.operations.length = 0;
		fixture.preview.clearInput();
		assert.deepEqual([fixture.player.hasAttribute('src'), fixture.revoked, fixture.operations], [false, [url], ['pause', 'load-cleared', 'revoke']]);
	}
});

test('Video playback preferences apply live, survive replacing the player and leave audio manual', async () => {
	for (const kind of ['audio', 'video'] as const) {
		using fixture = new MediaFixture(kind);
		await fixture.preview.setInput({ resource: URI.file('/media/first') }, new AbortController().signal);
		await fixture.configuration.updateValue('mediaPreview.video.autoPlay', true);
		await fixture.configuration.updateValue('mediaPreview.video.loop', true);
		assert.deepEqual([fixture.player.autoplay, fixture.player.loop], [kind === 'video', kind === 'video']);
		await fixture.preview.setInput({ resource: URI.file('/media/second') }, new AbortController().signal);
		assert.deepEqual([fixture.player.autoplay, fixture.player.loop], [kind === 'video', kind === 'video']);
		await fixture.configuration.updateValue('mediaPreview.video.autoPlay', undefined);
		await fixture.configuration.updateValue('mediaPreview.video.loop', undefined);
		assert.deepEqual([fixture.player.autoplay, fixture.player.loop], [false, false]);
	}
});

test('Audio and video keep first-open read failures in the pane and retry them', async () => {
	for (const kind of ['audio', 'video'] as const) {
		using fixture = new MediaFixture(kind);
		let reads = 0;
		fixture.read = async () => {
			if (++reads === 1) { throw new Error('Read denied'); }
			if (reads === 2) { throw new Error('Still unavailable'); }
			return new Uint8Array([1, 2, 3]);
		};
		await fixture.preview.setInput({ resource: URI.file('/media/retry'), label: 'Retry sample' }, new AbortController().signal);

		const failure = fixture.browser.window.document.querySelector<HTMLElement>('[role="alert"]')!;
		assert.match(failure.textContent!, /Could not load media: Error: Read denied/);
		const retry = fixture.browser.window.document.querySelector('button');
		assert.ok(retry, 'failed media load should expose a Retry button');
		assert.equal(retry.textContent?.trim(), 'Retry');
		assert.equal(fixture.player.hasAttribute('src'), false);

		retry.click();
		await setImmediate();
		assert.deepEqual([failure.hidden, failure.textContent, retry.hidden, fixture.player.hasAttribute('src')], [false, 'Could not load media: Error: Still unavailable', false, false]);
		retry.click();
		await setImmediate();
		const url = fixture.player.src;
		assert.deepEqual([failure.hidden, fixture.player.hasAttribute('src'), fixture.revoked], [true, true, []]);
		fixture.preview.clearInput();
		assert.deepEqual([fixture.player.hasAttribute('src'), fixture.revoked], [false, [url]]);
	}
});

test('A late media error from the previous player cannot replace a newer preview state', async () => {
	using fixture = new MediaFixture();
	await fixture.preview.setInput({ resource: URI.file('/media/old.mp3'), label: 'Old song' }, new AbortController().signal);
	const oldPlayer = fixture.player;
	const oldURL = oldPlayer.src;
	await fixture.preview.setInput({ resource: URI.file('/media/new.mp3'), label: 'New song' }, new AbortController().signal);
	const newPlayer = fixture.player;
	const newURL = newPlayer.src;

	oldPlayer.dispatchEvent(new fixture.browser.window.Event('error'));
	assert.deepEqual([
		oldPlayer === newPlayer,
		fixture.browser.window.document.querySelector<HTMLElement>('[role="alert"]')!.hidden,
		fixture.preview.getAccessibleContent().includes('New song'),
		fixture.revoked,
	], [false, true, true, [oldURL]]);
	fixture.preview.clearInput();
	assert.deepEqual(fixture.revoked, [oldURL, newURL]);
});

test('Closing while a media read is pending ignores its late failure and leaves no URL', async () => {
	const fixture = new MediaFixture();
	try {
		const pending = new DeferredPromise<Uint8Array>();
		fixture.read = () => pending.p;
		const opening = fixture.preview.setInput({ resource: URI.file('/media/closing.mp3') }, new AbortController().signal);
		const cancelled = assert.rejects(opening, /cancelled/);
		const player = fixture.player;
		fixture.preview.dispose();
		await pending.error(new Error('Late read failure'));
		await cancelled;
		assert.deepEqual([fixture.revoked, player.hasAttribute('src')], [[], false]);
	} finally {
		fixture.dispose();
	}
});

test('Cancelling a media load cannot replace a newer resource or allocate a URL', async () => {
	using fixture = new MediaFixture();
	const pending = new DeferredPromise<Uint8Array>();
	fixture.read = () => pending.p;
	const opening = fixture.preview.setInput({ resource: URI.file('/old.mp3') }, new AbortController().signal);
	const cancelled = assert.rejects(opening, /cancelled/);
	fixture.read = async () => new Uint8Array([1, 2, 3]);
	await fixture.preview.setInput({ resource: URI.file('/new.mp3'), label: 'New song' }, new AbortController().signal);
	await pending.error(new Error('Old media read failed'));
	await cancelled;
	assert.match(fixture.preview.getAccessibleContent(), /New song/);
	assert.deepEqual([
		fixture.preview.getAccessibleContent().includes('Old media read failed'),
		fixture.browser.window.document.querySelector<HTMLElement>('[role="alert"]')!.hidden,
		fixture.browser.window.document.querySelector<HTMLButtonElement>('button')!.hidden,
		fixture.revoked.length,
	], [false, true, true, 0]);
});

test('Playback failure and accessible metadata are translated into Chinese', async () => {
	const catalog = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsMessages('zh-CN', catalog.bundles);
	using fixture = new MediaFixture();
	await fixture.preview.setInput({ resource: URI.file('/song.wav') }, new AbortController().signal);
	assert.match(fixture.preview.getAccessibleContent(), /文件大小：3 字节[\s\S]*时长：2 秒[\s\S]*已暂停/);
	assert.match(fixture.preview.getAccessibleContent(), /位置：0 秒[\s\S]*音量：100%[\s\S]*播放速度：1×/);
	fixture.player.dispatchEvent(new fixture.browser.window.Event('error'));
	assert.match(fixture.browser.window.document.querySelector('[role="alert"]')!.textContent!, /无法播放此媒体文件/);
	assert.equal(fixture.browser.window.document.querySelector('button')!.textContent, '重试');
	for (const [code, message] of [[FileSystemProviderErrorCode.NoPermissions, '没有权限读取此文件。'], [FileSystemProviderErrorCode.FileNotFound, '找不到文件。']] as const) {
		fixture.read = async () => { throw createFileSystemProviderError('File service detail', code); };
		await fixture.preview.setInput({ resource: URI.file('/song.wav') }, new AbortController().signal);
		assert.equal(fixture.preview.getAccessibleContent(), `无法加载媒体：${message}`);
		assert.equal(fixture.browser.window.document.querySelector('[role="alert"]')?.textContent, `无法加载媒体：${message}`);
	}
	assert.equal(Array.from(fixture.browser.window.document.querySelectorAll('button')).some(button => button.textContent?.trim() === '以只读文本打开' && !button.hidden), true);
	assert.equal(fixture.browser.window.document.querySelector('button')!.textContent, '重试');
});


test('Media file changes stop playback, replace the URL and recover from a failed read', async () => {
	using fixture = new MediaFixture();
	const resource = URI.file('/song.wav');
	await fixture.preview.setInput({ resource }, new AbortController().signal);
	const firstURL = fixture.player.src;
	await fixture.player.play();
	fixture.read = async () => { throw new Error('Read denied'); };
	fixture.changes.fire({ resources: [resource] });
	await setImmediate();
	assert.deepEqual([fixture.playing, fixture.revoked], [false, [firstURL]]);
	assert.match(fixture.preview.getAccessibleContent(), /Could not load media: Error: Read denied/);
	fixture.read = async () => new Uint8Array([4, 5]);
	fixture.changes.fire({ resources: [resource] });
	await setImmediate();
	assert.match(fixture.preview.getAccessibleContent(), /2 bytes/);
	assert.ok(fixture.player.src);
	assert.notEqual(fixture.player.src, firstURL);
});
