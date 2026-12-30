import { setARIAContainer } from '../../../../../../base/browser/ui/aria/aria.js';
import { IChatSessionNavigationService } from '../../../../../services/chat/common/chatSessionNavigationService.js';
import type { ChatDraftMedia } from '../../../../../services/chat/common/chatContextService.js';
import { Event, Emitter } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IAccessibleViewService } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { BrowserClipboardService } from '../../../../../../platform/clipboard/browser/clipboardService.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { ContextKeyService, IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService, IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { BrowserContextViewService } from '../../../../../../platform/contextview/browser/contextViewService.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import { darkColorTheme, lightColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme } from '../../../../../../platform/theme/common/colorTheme.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { EditorPanes } from '../../../../../browser/editor.js';
import { type EditorPane } from '../../../../../browser/parts/editor/editorPane.js';
import { binaryDiffEditorDescriptor } from '../../../../../browser/parts/editor/binaryDiffEditor.js';
import { StatusbarService, StatusbarPart } from '../../../../../browser/parts/statusbar/statusbarPart.js';
import type { IResourceEditorInput } from '../../../../../common/editor.js';
import { createBinaryDiffEditorInput } from '../../../../../common/editor/diffEditorInput.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IStatusbarService, StatusbarAlignment } from '../../../../../services/statusbar/browser/statusbar.js';
import { registerTestComponentServices } from '../../../../../test/common/testEditorServices.js';
import { bindTestColorTheme } from '../../../../../../../../test/fixtures/browser/themeFixture.js';
import audioFixture from '../../../../../../../../crates/utils/audio/tests/fixtures/tone.wav?url';
import videoFixture from '../../../../../../../../test/smoke/fixtures/media-preview.webm?url';
import { MediaPreview } from '../../../browser/mediaPreview.js';
import { ImagePreviewEditor } from '../../../browser/imagePreviewEditor.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../../common/contributions.js';
import { IEditorPaneService } from '../../../../../services/editor/common/editorPaneService.js';
import { ImagePreviewConfiguration } from '../../../common/mediaPreview.js';
import { IWebWorkerService } from '../../../../../../platform/webWorker/browser/webWorkerService.js';
import { WebWorkerService } from '../../../../../../platform/webWorker/browser/webWorkerServiceImpl.js';
import '../../../browser/mediaPreview.contribution.js';

const resources = new DisposableStore();
resources.add(setARIAContainer(document.body));
const services = resources.add(new InstantiationService());
services.registerInstance(IChatSessionNavigationService, {
	appendToActiveDraft: async (text: string, capture?: ChatDraftMedia) => {
		const items = await capture?.capture(new AbortController().signal) ?? [];
		document.body.dataset.media = JSON.stringify(await Promise.all(items.map(async item => {
			const blob = new Blob([new Uint8Array(item.bytes)]);
			if (item.kind === 'audio') {
				const buffer = await new OfflineAudioContext(1, 1, 24000).decodeAudioData(await blob.arrayBuffer());
				return { kind: item.kind, duration: buffer.duration, audible: buffer.getChannelData(0).some(value => value !== 0) };
			}
			const image = await createImageBitmap(blob);
			const dimensions = { kind: item.kind, width: image.width, height: image.height };
			image.close();
			return dimensions;
		})));
		document.body.dataset.capture = String(items[0]?.bytes.byteLength ?? 0);
		document.body.dataset.draft = text;
	},
} as unknown as IChatSessionNavigationService);
const configuration = resources.add(new InMemoryConfigurationService());
services.registerInstance(IConfigurationService, configuration);
const themes = resources.add(new TestThemeService(darkColorTheme));
services.registerInstance(IThemeService, themes);
registerTestComponentServices(services, document);
services.registerInstance(IWebWorkerService, new WebWorkerService());
resources.add(bindTestColorTheme(themes, document.body));
services.registerInstance(IClipboardService, resources.add(new BrowserClipboardService(navigator.clipboard)));
services.registerInstance(IContextKeyService, resources.add(new ContextKeyService()));
services.registerInstance(IAccessibleViewService, {
	_serviceBrand: undefined,
	show: () => false, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp: () => { },
	dispose: () => { }, [Symbol.dispose]: () => { },
});
services.registerInstance(IContextMenuService, {
	_serviceBrand: undefined,
	contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None,
	showContextMenu: delegate => { document.querySelector('#menu')!.textContent = delegate.getActions?.().map(action => action.label).join(', ') ?? ''; },
	hideContextMenu: () => { },
});
services.registerInstance(IQuickInputService, resources.add(new TestQuickInputService({ container: document.body })));
const statusbar = resources.add(new StatusbarService());
services.registerInstance(IStatusbarService, statusbar);
services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(document.body)));
resources.add(services.createInstance(StatusbarPart, document.querySelector<HTMLElement>('#statusbar')!));
resources.add(statusbar.onDidChangeEntries(() => {
	document.querySelector('#status')!.textContent = statusbar.getEntries(StatusbarAlignment.Right).map(item => item.entry.text).join(' ');
}));
let current: EditorPane | undefined;
let activeInput: IResourceEditorInput | undefined;
const active = resources.add(new Emitter<void>());
services.registerInstance(IEditorService, {
	_serviceBrand: undefined,
	onDidActiveEditorChange: active.event, onDidVisibleEditorsChange: active.event,
	get activeEditor() { return activeInput; }, get activeEditorPane() { return current; },
	get visibleEditors() { return activeInput ? [activeInput] : []; }, get visibleEditorPanes() { return current ? [current] : []; },
	openEditor: async input => { await open(input); return current; }, focusActiveEditor: () => current?.focus(),
	save: async () => ({ success: true, editors: [] }), saveAll: async () => ({ success: true, editors: [] }),
});
const contributions = resources.add(WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, ['workbench.contrib.mediaPreviewStatusBar']));
await contributions.advance(WorkbenchPhase.AfterRestored);
resources.add(EditorPanes.registerEditorPane(binaryDiffEditorDescriptor()));
const container = document.querySelector<HTMLElement>('#editor')!;

async function open(input: IResourceEditorInput, playerKind?: 'audio' | 'video'): Promise<void> {
	current?.clearInput();
	current?.dispose();
	current = playerKind ? services.createInstance(MediaPreview, playerKind, playerKind)
		: await services.get(IEditorPaneService).instantiateEditorPane(EditorPanes.getEditorPane(input)!, { instantiationService: services, input });
	activeInput = input;
	current.create(container);
	current.setVisible(true);
	active.fire();
	await current.setInput(input, new AbortController().signal);
	current.layout({ width: container.clientWidth, height: container.clientHeight });
}

async function source(format: string, width = 800, height = 600): Promise<IResourceEditorInput> {
	let bytes: Uint8Array;
	if (format === 'svg') {
		bytes = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="red"/></svg>`);
	} else if (format === 'gif') {
		bytes = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), char => char.charCodeAt(0));
	} else {
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext('2d')!;
		context.fillStyle = 'red';
		context.fillRect(0, 0, width, height);
		const mime = format === 'jpg' ? 'image/jpeg' : `image/${format}`;
		const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!), mime));
		bytes = new Uint8Array(await blob.arrayBuffer());
	}
	return { resource: URI.file(`/images/product.${format}`), initialBytes: bytes, readOnly: true };
}

window.imagePreviewFixture = {
	configure: (key: keyof typeof ImagePreviewConfiguration, value: unknown) => configuration.updateValue(ImagePreviewConfiguration[key], value),
	open: async (format: string, width?: number, height?: number) => open(await source(format, width, height)),
	openPlayer: async kind => {
		const audio = kind === 'audio';
		const initialBytes = new Uint8Array(await (await fetch(audio ? audioFixture : videoFixture)).arrayBuffer());
		await open({ resource: URI.file(audio ? '/media/test.wav' : '/media/test.webm'), initialBytes, contentType: audio ? 'audio/wav' : 'video/webm' }, kind);
		const player = container.querySelector(kind)!;
		if (!player.readyState) await new Promise(resolve => player.addEventListener('loadedmetadata', resolve, { once: true }));
		player.currentTime = .25;
	},
	openDiff: async () => {
		const original = await source('png');
		const modified = { ...await source('png', 320, 240), resource: URI.file('/images/modified.png') };
		await open(createBinaryDiffEditorInput(original, modified));
	},
	state: () => current instanceof ImagePreviewEditor ? current.imageViewer.getViewState() : undefined,
	theme: (name: string) => themes.setColorTheme(({ dark: darkColorTheme, light: lightColorTheme, hcDark: highContrastDarkColorTheme, hcLight: highContrastLightColorTheme })[name] ?? darkColorTheme),
	close: () => { current?.clearInput(); current?.dispose(); current = undefined; activeInput = undefined; active.fire(); },
};
document.body.dataset.ready = 'true';
window.addEventListener('pagehide', () => { current?.dispose(); resources.dispose(); }, { once: true });

declare global {
	interface Window {
		imagePreviewFixture: {
			configure(key: keyof typeof ImagePreviewConfiguration, value: unknown): Promise<void>;
			open(format: string, width?: number, height?: number): Promise<void>;
			openPlayer(kind: 'audio' | 'video'): Promise<void>;
			openDiff(): Promise<void>;
			state(): { scale: number | 'fit'; scrollLeft: number; scrollTop: number } | undefined;
			theme(name: string): void;
			close(): void;
		};
	}
}
