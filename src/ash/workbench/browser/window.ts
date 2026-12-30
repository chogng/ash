import { cloneDocumentStyles } from '../../base/browser/domStylesheets.js';
import {
	isRegisteredWindow,
	mainWindow,
	registerWindow,
	registerWindowDragRegions,
	suspendWindowDrag,
	type CodeWindow,
} from '../../base/browser/window.js';
import { onUnexpectedError } from '../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../base/common/lifecycle.js';
import { environment, isMacintosh } from '../../base/common/platform.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { WorkbenchConfiguration } from '../common/configuration.js';
import { type WorkbenchState, workbenchStateToString } from '../../platform/workspace/common/workspace.js';
import { type IWorkbenchHostService, type WorkbenchTextDownload } from '../services/host/common/workbenchHostService.js';
import { addDisposableListener, h, isHTMLElement } from '../../base/browser/dom.js';
import { IHostService } from '../services/host/browser/host.js';

/** Coordinates element and host-window focus for a window's lifetime. */
export abstract class BaseWindow extends Disposable {
	constructor(
		targetWindow: CodeWindow,
		@IHostService protected readonly hostService: IHostService,
	) {
		super();
		const prototype = targetWindow.HTMLElement.prototype;
		const originalFocus = prototype.focus;
		const owner = this;
		let focusRevision = 0;
		this._register(addDisposableListener(targetWindow, 'blur', () => { focusRevision++; }));
		const focus = function (this: HTMLElement, options?: FocusOptions): void {
			const revision = ++focusRevision;
			const document = this.ownerDocument;
			const needsWindowFocus = !document.hasFocus();
			originalFocus.call(this, options);
			if (!needsWindowFocus) { return; }
			// The native page can have focus while every Workbench document is blurred.
			// Ask the existing host registry before bringing a window to the front.
			void owner.hostService.getWindows({ includeAuxiliaryWindows: true }).then(windows => {
				const window = document.defaultView;
				if (owner.isDisposed || revision !== focusRevision || !window || window.closed ||
					!this.isConnected || document.activeElement !== this || !windows.some(window => window.focused)) {
					return;
				}
				return owner.hostService.focus(window);
			}).catch(error => {
				if (!owner.isDisposed) { onUnexpectedError(error); }
			});
		};
		prototype.focus = focus;
		this._register(toDisposable(() => {
			if (prototype.focus === focus) { prototype.focus = originalFocus; }
		}));
	}
}

export interface WorkbenchWindowOptions {
	readonly root: HTMLElement;
	readonly workbenchState: WorkbenchState;
}

/** Return titlebar clicks to the document while an input or popup needs outside clicks. */
export function registerWorkbenchWindowDrag(root: HTMLElement): IDisposable {
	const document = root.ownerDocument;
	const resources = new DisposableStore();
	resources.add(registerWindowDragRegions(document, enabled => root.classList.toggle('window-drag-suspended', !enabled)));
	const field = resources.add(new MutableDisposable());
	resources.add(addDisposableListener(root, 'focus', event => {
		const target = event.composedPath()[0];
		// Editor and terminal inputs retain keyboard focus during ordinary window dragging.
		if (isHTMLElement(target) && target.matches(':read-write') && !target.matches('.stanza-editor-input, .stanza-native-ime-text-area, .xterm-helper-textarea')) {
			field.value = suspendWindowDrag(document);
		}
	}, true));
	// An inline editor can remove itself on blur before focusout reaches the root.
	resources.add(addDisposableListener(root, 'blur', () => field.clear(), true));
	return resources;
}

/**
 * Owns the browser-window identity and document integration for one Workbench.
 *
 * Workbench services and Parts use `ownerDocument`; this class owns the
 * corresponding window registration, stylesheet projection, root attributes,
 * and deterministic teardown.
 */
export class WorkbenchWindow
	extends Disposable
	implements IWorkbenchHostService {
	declare readonly _serviceBrand: undefined;
	readonly root: HTMLElement;
	readonly ownerDocument: Document;
	readonly targetWindow: Window | null;

	constructor(
		options: WorkbenchWindowOptions,
		@IConfigurationService configuration: IConfigurationService,
	) {
		super();
		this.root = options.root;
		this.ownerDocument = options.root.ownerDocument;
		this.targetWindow = this.ownerDocument.defaultView;

		options.root.classList.add('ash-workbench');
		this._register(registerWorkbenchWindowDrag(options.root));
		options.root.setAttribute('data-runtime', environment.runtime);
		options.root.setAttribute('data-os', environment.os);
		if (isMacintosh) {
			const updateFontAliasing = () => {
				this.root.dataset.fontAliasing = configuration.getValue<boolean>(WorkbenchConfiguration.fontAliasing) ? 'antialiased' : 'default';
			};
			updateFontAliasing();
			this._register(configuration.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration(WorkbenchConfiguration.fontAliasing)) updateFontAliasing();
			}));
		}
		this.setWorkbenchState(options.workbenchState);
		this._register(toDisposable(() => {
			options.root.classList.remove('ash-workbench');
			options.root.removeAttribute('data-runtime');
			options.root.removeAttribute('data-os');
			options.root.removeAttribute('data-font-aliasing');
			options.root.removeAttribute('data-workbench-state');
			options.root.replaceChildren();
		}));

		if (
			this.targetWindow &&
			!isRegisteredWindow(this.targetWindow)
		) {
			this._register(registerWindow(this.targetWindow));
		}
		if (this.ownerDocument !== mainWindow.document) {
			this._register(cloneDocumentStyles(
				mainWindow.document,
				this.ownerDocument,
			));
		}
		if (this.targetWindow) {
			const onError = (event: ErrorEvent): void => {
				const source = event.filename ? ` (${event.filename}:${event.lineno}:${event.colno})` : '';
				onUnexpectedError(event.error ?? new Error(`${event.message || 'Unexpected browser error'}${source}`));
				event.preventDefault();
			};
			const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
				onUnexpectedError(event.reason);
				event.preventDefault();
			};
			this.targetWindow.addEventListener('error', onError);
			if (this.targetWindow !== mainWindow) this.targetWindow.addEventListener('unhandledrejection', onUnhandledRejection);
			this._register(toDisposable(() => {
				this.targetWindow?.removeEventListener('error', onError);
				if (this.targetWindow !== mainWindow) this.targetWindow?.removeEventListener('unhandledrejection', onUnhandledRejection);
			}));
		}
	}

	downloadText(download: WorkbenchTextDownload): void {
		if (!this.targetWindow) throw new Error('Text download requires a browser window');
		const targetWindow = this.targetWindow as Window & typeof globalThis;
		const url = targetWindow.URL.createObjectURL(new targetWindow.Blob([download.content], { type: download.mediaType }));
		const anchor = h(this.ownerDocument, 'a');
		anchor.href = url;
		anchor.download = download.fileName;
		anchor.click();
		targetWindow.setTimeout(() => targetWindow.URL.revokeObjectURL(url), 0);
	}

	setWorkbenchState(state: WorkbenchState): void {
		this.root.setAttribute(
			'data-workbench-state',
			workbenchStateToString(state),
		);
	}
}
