import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { byteSource, type IByteSource } from '../../../../base/common/byteStream.js';
import { fileByteSource } from '../../../../platform/files/common/io.js';
import { pickArtifactSource, saveArtifactSource } from '../../artifact/browser/artifactSource.js';
import { assetFiles, encodeCanvasSource, type CanvasSource } from './canvasSource.js';
import { CanvasMediaImports } from './canvasMediaImports.js';
import { CanvasLibraries } from './canvasLibraries.js';
import { canPatchTiles, type CanvasDirectory, type NativeSnapshot } from '../common/model/canvasPackage.js';
import { decodeCanvasMedia, type CanvasTiles, CanvasPackageMedia, readCanvasPackage, writeCanvasMedia, writeCanvasPackage } from './canvasPackageFiles.js';
import { CanvasDocumentCache } from './canvasDocumentCache.js';
import { artifactDigest, managedArtifactResource, readArtifactState } from '../../artifact/common/artifactStorage.js';
import { artifactFilesRoot, isArtifactDirectory } from '../../../../platform/artifactCatalog/common/artifactFiles.js';
import { canvasDocumentName, getCanvasDocumentOptions, type CanvasPageReader } from './canvasDocumentOptions.js';
import { ArtifactVersionHistory, versionConflict } from '../../artifact/browser/artifactVersionHistory.js';
import { ensureCanvasVectorGeometry } from './rendering/canvasVectorGeometry.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { measureCanvasText, clearCanvasTextMeasurements } from './rendering/canvasTextRendering.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { CanvasWorkspaceId, canvasModes, legacySitesResource, type CanvasKind } from '../common/canvasKinds.js';
import { Emitter } from '../../../../base/common/event.js';
import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { isRecord } from '../../../../base/common/types.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { DeferredPromise, RunOnceScheduler, TaskQueue } from '../../../../base/common/async.js';
import { Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { disposableWindowTimeout } from '../../../../base/browser/scheduler.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2, type ILocalizedString } from '../../../../nls.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ConfirmResult, IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IArtifactWriteService } from '../../../../platform/artifactCatalog/common/artifactWrites.js';
import { CanvasWriteAccess, canvasWriteConflict } from './canvasWriteAccess.js';
import { FileNotFoundError, FileRevisionConflictError, IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasAsset, type CanvasAssetVersion, type CanvasVideoSource, type CanvasDocument, type CanvasShape } from '../common/model/canvasDocument.js';
import type { CanvasBounds, CanvasPoint } from '../common/canvasGeometry.js';
import { CanvasMediaPreview, type CanvasImageSource, renderCanvasPng } from './rendering/canvasMedia.js';
import type { CanvasWrite } from '../common/engine/canvasRuntime.js';
import { CanvasModel } from '../common/model/canvasModel.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { CanvasResources } from '../common/model/canvasResources.js';
import { exportCanvasSvg } from './rendering/canvasSvgRenderer.js';
import type { IWorkingCopy } from '../../../../workbench/services/workingCopy/common/workingCopy.js';
import { updateCreatedArtifactTitle } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';

export interface CanvasExportStream extends IByteSource {
	dispose(): Promise<void>;
}

type CanvasExport = { title: string; filename: string; extension: string; } & (
	| { content: string; }
	| { render(document: CanvasDocument): Promise<string | Uint8Array>; }
	| { readonly pageId?: string; generate(signal: AbortSignal, report: (progress: number) => void, services: IInstantiationService): Promise<Uint8Array | CanvasExportStream>; isCurrent?(): boolean; }
);

export interface CanvasInput {
	readonly cache?: CanvasDocumentCache;
	readonly source?: CanvasSource;
	readonly kind: CanvasKind;
	readonly id: string;
	readonly resource: URI;
	readonly shapes?: readonly CanvasShape[];
	readonly resources?: CanvasResources;
	readonly assets?: readonly CanvasAsset[];
	readonly media?: ReadonlyMap<string, Uint8Array>;
	readonly title?: string;
}

export function canvasActiveDocumentKey(mode: string): string {
	return `artifacts.${mode}.activeDocument`;
}

export function readActiveCanvasDocument(storage: IStorageService, key: string, home: URI): string | undefined {
	const value = readArtifactState(storage, key);
	if (!value) return undefined;
	try {
		const resource = URI.parse(value, true);
		return isArtifactDirectory(resource, home) && resource.path === home.path + '/' + basename(resource) ? value : undefined;
	} catch { return undefined; }
}

/** Each workspace owns its file identity and saved revision independently of the active canvas. */
export class CanvasWorkingCopy extends Disposable implements IWorkingCopy {
	public readonly mode: CanvasWorkspaceId;
	private readonly artifact: Pick<CanvasInput, 'kind' | 'id' | 'resource'> | undefined;
	private readonly cache: CanvasDocumentCache;
	public get savedResource(): URI | undefined {
		return (this.file?.resource ?? this.artifact?.resource)?.joinPathSegment('manifest.json');
	}
	public get savedRevision(): string | undefined { return this.file?.revision; }
	public get workspaceKey(): string | undefined { return this.artifact && `canvas:${this.artifact.id}`; }
	public get artifactKind(): CanvasKind | undefined { return this.artifact?.kind; }
	/** A Motion document retains its kind when opened in the Design workspace. */
	public get kind(): CanvasKind { return this.artifactKind ?? this.mode; }
	public get pageViewOptions() { return getCanvasDocumentOptions(this.kind)?.pageView; }
	public get isPageBased(): boolean { return !!this.pageViewOptions; }
	public readonly resource: URI;
	public readonly typeId = 'artifactCanvas';
	public readonly backupKind = 'structuredDocument' as const;
	public readonly backupContentType = 'application/vnd.ash.design+json';
	private readonly access: CanvasWriteAccess;
	private recovery?: Promise<void>;
	public get isReadOnly(): boolean { return this.access.readOnly; }
	/** A tool or history capture can precede the first lease, but never span a lease change. */
	public captureWriteCheck(allowAcquisition = false): (version: string) => boolean {
		let generation = this.access.generation;
		return version => {
			if (allowAcquisition) generation ??= this.access.generation;
			return !this.isDisposed && !this.isBusy && !this.hasExternalChange && generation === this.access.generation && this.model.version === version;
		};
	}
	private externalChange = false;
	private externalCheckVersion = 0;
	private readonly externalChangeEmitter = this._register(new Emitter<void>());
	public readonly onDidChangeExternalChange = this.externalChangeEmitter.event;
	public get hasExternalChange(): boolean { return this.externalChange; }
	private media = new Map<string, Uint8Array>();
	private packageMedia?: CanvasPackageMedia;
	private importedMedia?: CanvasSource['media'];
	private readonly lifetime = new AbortController();
	public readonly model: CanvasModel;
	private readonly changeEmitter = this._register(new Emitter<{ readonly message?: string; readonly autoSave?: boolean; }>());
	public readonly onDidChange = this.changeEmitter.event;
	private readonly exportEmitter = this._register(new Emitter<number | undefined>());
	readonly onDidChangeExportProgress = this.exportEmitter.event;
	private exporting: AbortController | undefined;

	cancelExport(): void { this.exporting?.abort(); }
	private readonly labelChange = this._register(new Emitter<void>());
	public readonly onDidChangeLabel = this.labelChange.event;
	private readonly dirtyChange = this._register(new Emitter<void>());
	private readonly contentChange = this._register(new Emitter<void>());
	public readonly onDidChangeContent = this.contentChange.event;
	public readonly onDidChangeDirty = this.dirtyChange.event;
	private file: { resource: URI; revision: string; } | undefined;
	private readonly saved = this._register(new MutableDisposable<ReturnType<CanvasModel['checkpoint']>>());
	private fileOperation: DeferredPromise<void> | undefined;
	private get isFileOperationRunning(): boolean { return this.fileOperation !== undefined; }
	private set isFileOperationRunning(running: boolean) {
		if (running) { this.fileOperation ??= new DeferredPromise<void>(); }
		else {
			const operation = this.fileOperation;
			this.fileOperation = undefined;
			void operation?.complete(undefined);
		}
	}
	private readonly autoSaveTimer = this._register(new MutableDisposable<IDisposable>());
	private pinnedSave?: NativeSnapshot;
	private directory?: CanvasDirectory;
	private activeTiles?: CanvasTiles;
	private get tiles(): CanvasTiles | undefined { return this.activeTiles; }
	private set tiles(next: CanvasTiles | undefined) {
		this.activeTiles?.cancelPrefetch();
		this.activeTiles = next;
		this.viewportTime = undefined;
	}
	private viewportTime?: number;
	private savingTiles = false;
	private viewport?: CanvasBounds;
	private selected?: ReadonlySet<string>;
	private autoSavePromise: Promise<boolean> | undefined;
	private autoSaveRunning = false;
	private restoring = false;
	private restoreFailed = false;
	private autoSaveError = false;
	private readonly draftHome: URI;
	public readonly ready: Promise<void>;
	public get automaticallySaves(): boolean {
		return true;
	}
	public get needsSaveRetry(): boolean { return this.autoSaveError || this.restoreFailed; }
	public get isRestoring(): boolean { return this.restoring; }
	private get activeDocumentKey(): string { return canvasActiveDocumentKey(this.resource.path.slice(1)); }
	public get saveStatus(): string {
		if (this.isDirty && this.hasExternalChange) return localize('sessions.canvas.saveConflict', 'The saved canvas has changed. Save a copy to keep your edits.');
		if (this.isReadOnly) return localize('sessions.canvas.savedSnapshot', 'Read-only. Waiting for write access.');
		if (this.restoreFailed) { return localize('sessions.design.restoreFailed', 'Could not restore the design. Retry to reopen your saved work.'); }
		if (this.restoring) { return localize('sessions.design.restoring', 'Restoring design…'); }
		if (this.autoSaveError) { return localize('sessions.design.autoSaveFailed', 'Could not save changes. Your changes are still in the canvas.'); }
		if (this.artifact && !this.file && !this.isDirty && !this.autoSaveRunning) return localize('document.untitled', 'Untitled');
		return this.isDirty || this.autoSaveRunning ? localize('sessions.design.saving', 'Saving…') : localize('sessions.design.allSaved', 'All changes saved');
	}
	private mediaImports?: CanvasMediaImports;
	private designLibraries?: CanvasLibraries;
	public get imports(): CanvasMediaImports {
		return this.mediaImports ??= this.services.createInstance(CanvasMediaImports, this, this.lifetime.signal);
	}
	public get libraries(): CanvasLibraries {
		return this.designLibraries ??= this.services.createInstance(CanvasLibraries, this);
	}

	constructor(
		input: CanvasWorkspaceId | typeof legacySitesResource | CanvasInput,
		@IFileService private readonly files: IFileService,
		@IFileDialogService private readonly fileDialogs: IFileDialogService,
		@IDialogService private readonly dialogs: IDialogService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IStorageService private readonly storage: IStorageService,
		@IUserDataProfileService profiles: IUserDataProfileService,
		@IInstantiationService private readonly services: IInstantiationService,
	) {
		super();
		const initial = typeof input === 'string' ? undefined : input;
		this.artifact = initial && { kind: initial.kind, id: initial.id, resource: initial.resource };
		this.cache = initial?.cache ?? this._register(new CanvasDocumentCache(false));
		this.mode = input === legacySitesResource ? CanvasWorkspaceId.Design : typeof input === 'string' ? input : canvasModes[input.kind];
		const writes = this.services.invokeFunction(accessor => accessor.getOptional(IArtifactWriteService));
		this.access = this._register(new CanvasWriteAccess(writes, () => {
			this.autoSaveTimer.clear();
			this.changeEmitter.fire({ message: this.saveStatus });
			this.labelChange.fire();
		}));
		if (writes) this._register(writes.onDidReconnect(() => { if (this.access.generation) void this.retryWriteAccess(); }));
		this.model = this._register(new CanvasModel(this.mode, measureCanvasText, {
			checkWrite: () => { if (this.isReadOnly) throw canvasWriteConflict(); },
			resolveTextChanges: getCanvasDocumentOptions(this.kind)?.resolveTextChanges,
		}));
		if (initial?.source) {
			const { document, media } = initial.source;
			const { artifactId, createdAt } = this.model.value;
			this.importedMedia = media;
			this.model.replace(documentFromShapes(document.shapes, { ...document, documentId: initial.id, artifactId, createdAt }, document.assets));
		} else if (initial?.shapes) {
			if (initial.media) this.installMedia(initial.media);
			this.model.replace(documentFromShapes(initial.shapes, { ...this.model.value, documentId: initial.id, ...(initial.title !== undefined && { title: initial.title }), ...(initial.resources && { resources: initial.resources }) }, initial.assets));
		}
		this.resource = typeof input === 'string' ? URI.from({ scheme: 'ash-artifacts', path: `/${input}` }) : managedArtifactResource(input.kind, input.id);
		if (mainWindow.document.fonts) { this._register(addDisposableListener(mainWindow.document.fonts, 'loadingdone', () => { clearCanvasTextMeasurements(); if (!this.isReadOnly) this.model.refreshTextLayout(); })); }
		const created = initial?.source || initial?.shapes?.length || initial?.resources;
		if (!created) this.saved.value = this.model.checkpoint();
		this.draftHome = artifactFilesRoot(profiles.currentProfile.location);
		this._register(this.model.onDidChange(kind => {
			if (kind === 'replace') this.designLibraries?.clear();
			void ensureCanvasVectorGeometry(this.model.value.shapes)?.then(
				() => { if (!this.isDisposed) this.changeEmitter.fire({}); },
				error => { if (!this.isDisposed) this.report(String(error)); },
			);
			this.contentChange.fire();
			this.dirtyChange.fire();
		}));
		this._register(this.onDidChange(() => this.dirtyChange.fire()));
		const check = this._register(new RunOnceScheduler(() => void this.checkExternalChange(), 0));
		this._register(files.onDidChangeFiles(event => {
			// Providers invalidate physical paths, including ancestors of a moved package.
			const manifest = this.savedResource;
			if (manifest && this.file && !this.isFileOperationRunning && !this.restoring && event.contains(manifest)) {
				this.externalCheckVersion++;
				check.schedule();
			}
		}));
		this._register(toDisposable(() => { this.lifetime.abort(); this.tiles = undefined; this.pinnedSave?.root.free(); this.media.clear(); this.isFileOperationRunning = false; }));
		this._register(this.model.onDidChange(kind => {
			this.tiles?.cancelPrefetch();
			// A parent move or mode switch can invalidate every disk rectangle.
			// Merge the remaining leaves into the edited graph and its history.
			if (kind === 'edit' && this.tiles?.index.ranges && this.hasPendingTiles) {
				const snapshot = this.model.nativeSnapshot();
				using root = snapshot.root;
				if (!canPatchTiles(snapshot, { index: this.tiles.index, root: this.saved.value?.root, slots: this.tiles.slots })) {
					void this.loadBoard().catch(error => {
						if (!this.isDisposed) this.changeEmitter.fire({ message: String(error) });
					});
				}
			}
			this.scheduleAutoSave();
		}));
		const active = this.artifact
			? (initial?.shapes || initial?.source ? undefined : this.artifact.resource.toString())
			: this.automaticallySaves ? readActiveCanvasDocument(storage, this.activeDocumentKey, this.draftHome) : undefined;
		this.ready = active ? this.restoreAutoSavedDocument(active) : Promise.resolve();
		if (created) { this.scheduleAutoSave(); }
	}

	public get copyTitle(): ILocalizedString { return localize2('sessions.design.saveCopy', 'Save a copy'); }
	public get editorLabel(): string { return this.isReadOnly ? localize('sessions.canvas.readOnly', '[Read-only] {0}', this.name) : this.name; }
	public get name(): string {
		return canvasDocumentName(this.model.value, this.artifactKind);
	}
	public get isFileBusy(): boolean { return this.restoring || this.restoreFailed || (this.isFileOperationRunning && !this.autoSaveRunning); }
	public get isBusy(): boolean { return this.isReadOnly || this.isFileBusy; }
	public get isDirty(): boolean {
		const value = this.model.value;
		if (this.artifact && this.saved.value && !this.file && !value.shapes.length && !value.commentPins?.length && !value.assets.length && !value.background && !value.resources) return false;
		return !this.saved.value?.matches();
	}

	private nativePage?: Awaited<ReturnType<typeof readCanvasPackage>>['page'];
	private readonly pageReads = new TaskQueue();
	private readonly pageReader = this._register(new MutableDisposable<CanvasPageReader>());

	public setPageReader(reader: CanvasPageReader): void {
		if (this.isDisposed) reader.dispose();
		else this.pageReader.value = reader;
	}

	public async loadPage(id: string, current: () => boolean = () => true): Promise<boolean> {
		try {
			await this.pageReads.schedule(async () => {
				const page = this.model.value.shapes.find(shape => shape.id === id);
				if (current() && page?.kind === 'frame' && page.sourcePage !== undefined) await this.readPages([page.sourcePage]);
			});
			return !this.isDisposed && current() && this.model.value.shapes.some(shape => shape.id === id && shape.kind === 'frame' && shape.sourcePage === undefined);
		} catch (error) {
			if (!this.isDisposed && current()) this.services.get(INotificationService).error(localize('sessions.artifacts.pageFailed', 'Could not load this page. {0}', String(error)));
			return false;
		}
	}

	/** The current camera and an exact point query use the same block index.
	 * Serialize expansion so a late pan cannot replace a newer document. */
	public setViewport(view: CanvasBounds, selected?: ReadonlySet<string>): void {
		const old = this.viewport;
		const moved = !old || old.x !== view.x || old.y !== view.y || old.width !== view.width || old.height !== view.height;
		const now = performance.now();
		const elapsed = now - (this.viewportTime ?? now);
		if (moved) this.viewport = view;
		if (moved || this.viewportTime === undefined) this.viewportTime = now;
		this.selected = selected;
		if (this.isFileOperationRunning || !this.tiles) return;
		if (moved) this.tiles.touch(view);
		// A container command (for example, ungroup or duplicate) consumes
		// its full contents even when the selection is smaller than the board.
		const container = this.tiles.index.ranges && selected && [...selected].some(id => {
			const shape = this.model.getShapeEntry(id)?.shape;
			return shape?.kind === 'group' || shape?.kind === 'frame';
		});
		const tiles = this.tiles;
		const predict = () => {
			if (!moved || !old || !tiles.index.ranges || tiles !== this.tiles || this.viewport !== view || this.isFileOperationRunning) return;
			const saved = this.saved.value;
			if (saved?.root && !this.isDirty && !this.model.canUndo && !this.model.canRedo) {
				void tiles.prefetch(old, view, elapsed, { document: saved.document, root: saved.root });
			}
		};
		if (container || tiles.needs(view) || moved && tiles.overBudget) {
			void (container ? this.loadBoard() : this.loadBoard(this.viewport, true)).then(predict).catch(error => {
				if (!this.isDisposed) this.services.get(INotificationService).error(error);
			});
		} else predict();
	}

	public get hasPendingTiles(): boolean { return !!this.tiles && !this.tiles.complete; }

	public needsPoint(point: CanvasPoint): boolean {
		return !!this.tiles?.needs({ ...point, width: 0, height: 0 });
	}

	public loadBoard(view?: CanvasBounds, camera = false): Promise<void> {
		// Full-document commands may run during autosave. Never replace a
		// sparse baseline while its manifest is being committed.
		if ((view || this.savingTiles) && this.fileOperation) return this.fileOperation.p.then(() => this.loadBoard(view, camera));
		const tiles = this.tiles;
		if (!tiles) return Promise.resolve();
		return this.pageReads.schedule(async () => {
			if (this.isDisposed || tiles !== this.tiles || camera && this.viewport !== view || !tiles.needs(view) && !(view && tiles.overBudget)) return;
			const baseline = this.saved.value;
			if (!baseline?.root) throw versionConflict();
			// I/O can outlive the editor or lose the write lease.
			using root = baseline.root.duplicate();
			const saved = { document: baseline.document, root };
			const check = () => {
				if (this.isDisposed || tiles !== this.tiles || baseline !== this.saved.value) throw versionConflict();
			};
			await tiles.expand(view, (after, complete) => {
				check();
				if (this.isDirty || this.model.canUndo || this.model.canRedo) {
					this.model.expandBoard(saved, after, root => {
						if (complete && (tiles.index.ranges || !tiles.overBudget)) this.tiles = undefined;
						this.saved.value = this.model.checkpoint({ document: after, root });
					}, !!tiles.index.ranges);
				} else {
					this.model.replace(after, () => {
						if (complete && (tiles.index.ranges || !tiles.overBudget)) this.tiles = undefined;
						this.saved.value = this.model.checkpoint();
					}, 'hydrate');
				}
			}, undefined, {
				saved, camera: camera ? undefined : this.viewport,
				pins: () => {
					check();
					if (tiles.index.ranges) return this.isDirty || this.model.canUndo || this.model.canRedo ? undefined : this.selected ?? new Set<string>();
					return this.model.boardPins(saved.document, this.selected);
				},
			});
		});
	}

	/** Independent copies need all pages. Removing the source must also preserve pages reachable by undo. */
	public async loadAllPages(includeHistory = false): Promise<void> {
		await this.loadBoard();
		return this.pageReads.schedule(async () => {
			const indices = this.model.pendingPages(includeHistory);
			if (indices.length) await this.readPages(indices);
			if (this.model.pendingPages(includeHistory).length) throw versionConflict();
		});
	}

	private async readPages(indices: readonly number[]): Promise<void> {
		if (this.nativePage) {
			const read = this.nativePage;
			const pages = [];
			for (const index of indices) {
				const frame = await read(index);
				if (this.isDisposed || this.nativePage !== read) throw versionConflict();
				pages.push(frame);
			}
			const clean = !this.isDirty;
			this.model.resolvePages(indices, pages, [], {
				baseline: clean ? undefined : this.saved.value?.document,
				beforeNotify: baseline => {
					if (clean) this.saved.value = this.model.checkpoint();
					else if (baseline && baseline !== this.saved.value?.document) {
						this.saved.value = this.model.checkpoint({ document: baseline, content: serializeCanvasDocument(baseline) });
					}
				},
			});
			return;
		}
		const create = this.pageViewOptions?.createPageReader;
		if (!create || !this.artifact || this.artifact.id !== this.model.value.documentId) throw versionConflict();
		const { signal } = this.lifetime;
		const { artifactId } = this.model.value;
		signal.throwIfAborted();
		if (!this.pageReader.value) this.setPageReader(await create(this.services, this.artifact.id));
		signal.throwIfAborted();
		const pages = await this.pageReader.value!.read(indices, signal);
		signal.throwIfAborted();
		if (this.model.value.artifactId !== artifactId || this.model.value.documentId !== this.artifact.id) throw versionConflict();
		this.installMedia(pages.media);
		this.model.resolvePages(indices, pages.frames, pages.assets);
		if (!this.model.pendingPages(true).length) this.pageReader.clear();
	}

	/** Copy the current composition, including embedded media, without adopting the source's identity or history. */
	public async copyFrom(source: CanvasWorkingCopy): Promise<void> {
		await source.loadAllPages();
		await this.loadBoard();
		const { documentId, artifactId, title, createdAt } = this.model.value;
		const snapshot = source.model.value;
		await source.loadVideoSources(snapshot);
		for (const asset of snapshot.assets) {
			for (const version of assetFiles(asset)) this.media.set(version.sha256, source.readMedia(version));
		}
		this.model.replace(documentFromShapes(snapshot.shapes, { ...snapshot, documentId, artifactId, title, createdAt }, snapshot.assets));
		if (!await this.flushAutoSave()) throw new Error(this.saveStatus);
	}

	public async rename(title: string): Promise<void> {
		await this.ready;
		if (this.isDisposed || this.isBusy) throw new Error(this.saveStatus);
		this.model.setTitle(title);
		if (this.automaticallySaves && !await this.flushAutoSave()) throw new Error(this.saveStatus);
		if (this.artifact) updateCreatedArtifactTitle(this.storage, this.resource, this.name);
	}

	public async deleteManagedArtifact(retire: () => void): Promise<void> {
		if (!this.artifact) throw new Error('Only managed artifacts can be deleted here.');
		await this.ready;
		this.autoSaveTimer.clear();
		await this.autoSavePromise;
		if (this.isDisposed || this.isBusy) throw new Error(this.saveStatus);
		this.isFileOperationRunning = true;
		try {
			if (this.file) {
				const lease = this.access.generation;
				if (lease?.deletePackage) await lease.deletePackage(this.file.revision);
				else {
					const latest = await this.files.readFile(this.file.resource.joinPathSegment('manifest.json'));
					if (this.isDisposed || this.isReadOnly || latest.revision !== this.file.revision) throw versionConflict();
					await this.files.delete(this.artifact.resource, 'ignore', 'recursive');
				}
			}
			// Unpublish and dispose the copy while writes are locked, before history cleanup yields.
			retire();
			try { await new ArtifactVersionHistory(this.files, this.draftHome, this.resource).remove(); }
			catch (error) {
				await this.dialogs.error(localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.cleanup' }, 'The artifact was deleted, but its version history could not be removed.'), String(error));
			}
		} finally {
			if (!this.isDisposed) {
				this.isFileOperationRunning = false;
				this.scheduleAutoSave();
			}
		}
	}
	public backup(): string {
		const document = this.model.value;
		const media: Record<string, string> = {};
		for (const asset of document.assets) {
			for (const version of assetFiles(asset)) {
				// A recovery backup can reference an unchanged movie from its exact
				// saved baseline. Portable attachments load all sources beforehand.
				if (this.file && this.packageMedia?.has(version.sha256) && !this.media.has(version.sha256)) continue;
				media[version.sha256] = encodeBase64(VSBuffer.wrap(this.readMedia(version)));
			}
		}
		return JSON.stringify({ manifest: this.model.serialized, baseRevision: this.file?.revision, slots: this.hasPendingTiles ? this.tiles?.slots : undefined, media });
	}
	public restoreBackup(content: string): void | Promise<void> {
		if (this.isReadOnly) throw canvasWriteConflict();
		if (this.isRestoring || this.restoreFailed) throw versionConflict();
		const value: unknown = JSON.parse(content);
		if (!isRecord(value) || typeof value.manifest !== 'string' || !isRecord(value.media) || (value.baseRevision !== undefined && typeof value.baseRevision !== 'string') || Object.keys(value).some(key => key !== 'manifest' && key !== 'media' && key !== 'baseRevision' && key !== 'slots')) { throw new TypeError(localize('sessions.design.invalidBackup', 'Invalid design backup')); }
		const document = parseCanvasDocument(value.manifest);
		if (this.artifact && document.documentId !== this.artifact.id) throw versionConflict();
		if (this.file && value.baseRevision !== undefined && this.file.revision !== value.baseRevision) throw versionConflict();
		if (document.mode !== this.mode) { throw new TypeError(localize('sessions.artifacts.wrongMode', 'This document belongs to {0}. Open it in that Artifacts mode.', getArtifactTitle(document.mode))); }
		const media = new Map<string, Uint8Array>();
		for (const asset of document.assets) {
			for (const version of assetFiles(asset)) {
				const encoded = value.media[version.sha256];
				if (encoded === undefined && this.file && value.baseRevision === this.file.revision && this.packageMedia?.has(version.sha256)
					&& !('id' in version)) continue;
				media.set(version.sha256, decodeCanvasMedia(encoded));
			}
		}
		// Recover the original loaded ranges, even when the new camera sees
		// a different part of the board. Missing leaves are not deletions.
		if (value.slots !== undefined || this.tiles) {
			const file = this.file, version = this.model.version;
			const slots = value.slots;
			if (!file || file.revision !== value.baseRevision || !(this.directory?.tiles || this.directory?.ranges) || slots !== undefined && !Array.isArray(slots)) throw versionConflict();
			return this.pageReads.schedule(async () => {
				const read = await this.files.readFile(file.resource.joinPathSegment('manifest.json'));
				if (read.revision !== file.revision) throw versionConflict();
				const baseline = await readCanvasPackage(this.files, this.cache, read, this.lifetime.signal, undefined, slots);
				if (this.isDisposed || this.file !== file || this.model.version !== version || this.isReadOnly || this.isFileOperationRunning) throw versionConflict();
				this.model.replace(baseline.document, () => {
					this.tiles = baseline.tiles;
					this.saved.value = this.model.checkpoint();
				}, 'hydrate');
				this.model.replace(document, () => this.installMedia(media));
				if (this.viewport) this.setViewport(this.viewport, this.selected);
			});
		}
		// The persisted baseline and its media remain available to Revert after backup recovery.
		this.model.replace(document, () => this.installMedia(media));
	}

	public installMedia(media: ReadonlyMap<string, Uint8Array>): void {
		for (const [key, bytes] of media) { this.media.set(key, bytes); }
	}

	public async loadVideo(source: CanvasVideoSource): Promise<Uint8Array> {
		if (this.media.has(source.sha256) || !this.packageMedia) return this.readMedia(source);
		const media = this.packageMedia;
		const bytes = await media.video(source);
		if (this.isDisposed || this.packageMedia !== media) throw versionConflict();
		return bytes;
	}

	public async loadVideoSources(document: CanvasDocument = this.model.value): Promise<void> {
		for (const asset of document.assets) for (const version of asset.versions) {
			if (version.video) await this.loadVideo(version.video);
		}
	}

	public async mediaSource(version: CanvasAssetVersion | CanvasVideoSource): Promise<IByteSource> {
		if (this.file && this.packageMedia?.has(version.sha256) && !this.media.has(version.sha256)) {
			return fileByteSource(this.files, URI.joinPath(this.file.resource, version.path), this.lifetime.signal);
		}
		return byteSource(this.readMedia(version));
	}

	public readMedia(version: CanvasAssetVersion | CanvasVideoSource): Uint8Array {
		const bytes = this.media.get(version.sha256);
		if (!bytes) { throw new Error(localize('sessions.design.mediaMissing', 'Media data is missing: {0}', version.path)); }
		return bytes;
	}

	public getEmbeddedImageSources(document: CanvasDocument = this.model.value, media: ReadonlyMap<string, Uint8Array> = this.media): ReadonlyMap<string, CanvasImageSource> {
		return CanvasMediaPreview.getSources(document, version => media.get(version.sha256) ?? this.readMedia(version));
	}

	public report(message: string): void { this.changeEmitter.fire({ message }); }

	public async runFileEdit<T>(failure: string, edit: (version: string) => Promise<T>): Promise<T | undefined> {
		await this.ready;
		await this.autoSavePromise;
		if (this.isDisposed || this.isBusy) { return undefined; }
		this.isFileOperationRunning = true;
		this.changeEmitter.fire({});
		try {
			return await edit(this.model.version);
		}
		catch (error) {
			if (!this.isDisposed) { await this.dialogs.error(failure, String(error)); }
			return undefined;
		}
		finally {
			this.isFileOperationRunning = false;
			if (!this.isDisposed) { this.changeEmitter.fire({}); }
		}
	}

	public applyWithMedia(media: ReadonlyMap<string, Uint8Array>, commit: () => void): void {
		// The synchronous model event needs media ready for rendering. Roll back
		// additions if graph validation rejects the candidate before committing it.
		const added: string[] = [];
		for (const [hash, bytes] of media) { if (!this.media.has(hash)) { this.media.set(hash, bytes); added.push(hash); } }
		try { commit(); }
		catch (error) { for (const hash of added) { this.media.delete(hash); } throw error; }
	}

	public async save(signal: AbortSignal): Promise<void> { signal.throwIfAborted(); if (this.automaticallySaves) { await this.flushAutoSave(); } else { await this.saveDocument(); } }
	public async saveAs(resource: URI, signal: AbortSignal): Promise<void> { signal.throwIfAborted(); await this.saveDocument(resource); }
	private restoreSavedDocument(): void {
		const saved = this.saved.value;
		if (saved) this.model.replace(saved.document);
	}

	public async revert(signal: AbortSignal): Promise<void> { signal.throwIfAborted(); this.restoreSavedDocument(); }

	public exportImage(format: 'svg' | 'png'): Promise<void> {
		return this.exportDocument({
			title: format === 'png' ? localize('sessions.design.exportPng', 'Export PNG') : localize('sessions.design.export', 'Export SVG'),
			filename: `${this.mode}.${format}`, extension: format,
			render: async document => {
				await ensureCanvasVectorGeometry(document.shapes);
				if (format === 'png') await mainWindow.document.fonts?.ready;
				const svg = exportCanvasSvg(document, this.getEmbeddedImageSources(document), format === 'png' ? 16 : 0);
				return format === 'png' ? renderCanvasPng(mainWindow.document, svg, document.background) : svg;
			},
		});
	}

	public async exportDocument(output: CanvasExport): Promise<void> {
		const id = this.model.value.documentId;
		const currentDocument = () => !this.isDisposed && this.model.value.documentId === id;
		await this.ready;
		await this.autoSavePromise;
		if (this.isFileOperationRunning || !currentDocument()) return;
		const generate = 'generate' in output ? output : undefined;
		if (generate?.isCurrent?.() === false) return;
		this.isFileOperationRunning = true;
		this.changeEmitter.fire({});
		try {
			if (generate?.pageId) {
				if (!await this.loadPage(generate.pageId)) return;
			} else {
				await this.loadAllPages();
			}
			if (!currentDocument()) return;
			const document = this.model.value;
			const resource = await this.fileDialogs.showSaveDialog({ title: output.title, defaultUri: this.workspace.getWorkspace().folders[0]?.uri.joinPathSegment(output.filename), filters: [{ name: output.extension.toUpperCase(), extensions: [output.extension] }] });
			if (!resource || !currentDocument()) return;
			if ('generate' in output) {
				const controller = this.exporting = new AbortController();
				const signal = AbortSignal.any([controller.signal, this.lifetime.signal]);
				const current = () => !signal.aborted && this.model.value === document && generate?.isCurrent?.() !== false;
				if (!current()) return;
				this.exportEmitter.fire(0);
				const bytes = await output.generate(signal, progress => {
					if (!current()) controller.abort();
					else this.exportEmitter.fire(progress);
				}, this.services);
				if (bytes instanceof Uint8Array) {
					if (!current()) return;
					this.exporting = undefined;
					this.exportEmitter.fire(undefined);
					await this.files.writeFileBytes(resource, bytes, { create: true, overwrite: true });
				} else {
					try {
						if (!current()) return;
						using cancellation = CancellationTokenSource.fromAbortSignal(signal);
						async function* chunks(source: IByteSource) {
							for await (const chunk of source.stream()) {
								if (!current()) controller.abort();
								signal.throwIfAborted();
								yield chunk;
							}
							if (!current()) controller.abort();
							signal.throwIfAborted();
						}
						await this.files.writeFileStream(resource, chunks(bytes), cancellation.token, { sizeBytes: bytes.size, overwrite: true });
					} finally {
						await bytes.dispose();
					}
				}
			} else {
				const content = 'render' in output ? await output.render(document) : output.content;
				if (!currentDocument()) return;
				if (typeof content === 'string') await this.files.writeFile({ resource, content });
				else await this.files.writeFileBytes(resource, content, { create: true, overwrite: true });
			}
			if (!this.isDisposed) { this.changeEmitter.fire({ message: localize('sessions.design.exported', 'Exported {0}', basename(resource)) }); }
		} catch (error) {
			if (!this.isDisposed && !this.exporting?.signal.aborted) await this.dialogs.error(localize('sessions.design.exportFailed', 'Could not export the design.'), String(error));
		} finally {
			if (this.exporting) {
				this.exporting = undefined;
				this.exportEmitter.fire(undefined);
			}
			this.isFileOperationRunning = false;
			if (!this.isDisposed) { this.changeEmitter.fire({}); }
		}
	}

	// Both the editor and the working copy service can veto the same shutdown.
	private discardDecision?: Promise<boolean>;
	public confirmDiscard(): Promise<boolean> {
		return this.discardDecision ??= this.confirmDiscardOnce().finally(() => { this.discardDecision = undefined; });
	}

	/** Returns a shutdown/open veto, including a cancelled or failed save. */
	private async confirmDiscardOnce(): Promise<boolean> {
		if (this.automaticallySaves) {
			if (await this.flushAutoSave()) return false;
			if ((!this.isReadOnly && !this.hasExternalChange) || !this.isDirty || !this.file) return true;
			const version = this.model.version;
			const { confirmed } = await this.dialogs.confirm({
				message: localize('sessions.canvas.saveBeforeClose', 'Save your edits in a separate copy before closing?'),
				detail: localize('sessions.canvas.saveBeforeCloseDetail', 'The original canvas cannot be updated from this window.'),
				primaryButton: this.copyTitle.value,
			});
			if (!confirmed || this.isDisposed || this.model.version !== version) return true;
			if (!await this.exportSource() || this.model.version !== version) return true;
			// Only discard the local overlay after the recovery package is durable.
			this.autoSaveError = false;
			if (this.access.coordinated) this.access.suspend();
			this.restoreSavedDocument();
			return false;
		}
		if (this.isFileOperationRunning) { return true; }
		if (!this.isDirty) { return false; }
		this.isFileOperationRunning = true;
		this.changeEmitter.fire({});
		let result: ConfirmResult;
		try {
			result = await this.fileDialogs.showSaveConfirm([this.name]);
		} finally {
			this.isFileOperationRunning = false;
			if (!this.isDisposed) { this.changeEmitter.fire({}); }
		}
		if (result === ConfirmResult.CANCEL) { return true; }
		if (result === ConfirmResult.SAVE) { return !(await this.saveDocument()); }
		return false;
	}

	public async openDocument(): Promise<void> {
		if (this.artifact || !await this.flushAutoSave()) return;
		await this.services.invokeFunction(pickArtifactSource);
	}

	private async readDocument(root: URI): Promise<void> {
		if (!isArtifactDirectory(root, this.draftHome)) throw new TypeError('Invalid canvas directory');
		void this.cache.connect();
		using reserved = await this.access.reserve(root);
		this.lifetime.signal.throwIfAborted();
		const read = await this.files.readFile(root.joinPathSegment('manifest.json'));
		this.lifetime.signal.throwIfAborted();
		const { document, page, directory, tiles } = await readCanvasPackage(this.files, this.cache, read, this.lifetime.signal, this.viewport ?? (this.artifact ? { x: 0, y: 0, width: 0, height: 0 } : undefined));
		this.lifetime.signal.throwIfAborted();
		if (document.mode !== this.mode) { throw new TypeError(localize('sessions.artifacts.wrongMode', 'This document belongs to {0}. Open it in that Artifacts mode.', getArtifactTitle(document.mode))); }
		if (document.documentId !== basename(root)) {
			throw new TypeError(localize('sessions.design.invalidDocument', 'Invalid design document'));
		}
		const media = new CanvasPackageMedia(this.files, root, this.lifetime.signal);
		await media.open(document);
		if (this.isDisposed) { return; }
		this.model.replace(document, () => {
			reserved.adopt();
			this.file = { resource: root, revision: read.revision };
			this.nativePage = page;
			this.tiles = tiles;
			this.directory = directory;
			this.packageMedia = media;
			this.media = media.bytes;
			this.saved.value = this.model.checkpoint();
			this.setExternalChange(false);
			this.labelChange.fire();
		});
		this.changeEmitter.fire({ message: this.isReadOnly ? this.saveStatus : localize('sessions.design.opened', 'Opened {0}', this.name) });
	}

	/** Saved manifests share immutable, hash-verified media in the artifact package. */
	public async restoreVersion(content: string, expected: string): Promise<void> {
		const document = parseCanvasDocument(content);
		if (!this.artifact || document.mode !== this.mode || document.documentId !== this.artifact.id || this.model.version !== expected || document.artifactId !== this.model.value.artifactId) throw versionConflict();
		const current = this.captureWriteCheck();
		const media = new CanvasPackageMedia(this.files, this.artifact.resource, this.lifetime.signal);
		await media.open(document);
		for (const asset of document.assets) for (const version of asset.versions) {
			if (version.video) await media.video(version.video);
		}
		if (!current(expected)) throw versionConflict();
		this.model.replace(document, () => {
			this.tiles = undefined;
			this.installMedia(media.bytes);
		});
		if (!await this.flushAutoSave()) throw new Error(this.saveStatus);
	}

	public saveDocument(target?: URI): Promise<boolean> {
		return target ? this.exportSource(this.copyTitle.value, target) : this.flushAutoSave();
	}

	/** A source export never adopts the destination or advances the saved revision. */
	public async exportSource(title = this.copyTitle.value, target?: URI): Promise<boolean> {
		const id = this.model.value.documentId;
		await this.ready;
		await this.autoSavePromise;
		if (this.isFileBusy || this.isDisposed || this.model.value.documentId !== id) return false;
		this.isFileOperationRunning = true;
		this.changeEmitter.fire({});
		try {
			const resource = await saveArtifactSource(this.services, this.kind, title, async () => {
				if (this.model.value.documentId !== id) return undefined;
				const parts = await encodeCanvasSource(this);
				return this.model.value.documentId === id ? parts : undefined;
			}, this.lifetime.signal, target);
			if (!resource || this.isDisposed) return false;
			this.changeEmitter.fire({ message: localize('sessions.design.saved', 'Saved {0}', basename(resource)) });
			return true;
		} catch (error) {
			if (!this.isDisposed) await this.dialogs.error(localize('sessions.design.saveFailed', 'Could not save the design. Your changes are still in the canvas.'), String(error));
			return false;
		} finally {
			this.isFileOperationRunning = false;
			if (!this.isDisposed) this.changeEmitter.fire({});
		}
	}

	private async persistDocument(resource: URI, pinned?: NativeSnapshot): Promise<void> {
		let owned = pinned?.root;
		this.isFileOperationRunning = true;
		this.changeEmitter.fire({ autoSave: true });
		try {
			if (!isArtifactDirectory(resource, this.draftHome) || basename(resource) !== this.model.value.documentId) throw new TypeError('Invalid canvas directory');
			using reserved = await this.access.reserve(resource);
			reserved.check();
			const expectedRevision = this.file?.revision;
			// A leaf edit can reuse unloaded ranges. Structural edits need
			// the complete graph before pinning a revision.
			if (this.tiles) {
				this.savingTiles = true;
				await this.pageReads.schedule(async () => { });
			}
			if (this.tiles && !pinned) {
				const candidate = this.model.nativeSnapshot();
				if (canPatchTiles(candidate, { index: this.tiles.index, root: this.saved.value?.root, slots: this.tiles.slots })) owned = candidate.root;
				else candidate.root.free();
			}
			if (this.nativePage || this.tiles && !owned) {
				this.savingTiles = false;
				await this.loadAllPages(true);
			}
			const snapshot = pinned?.document ?? this.model.value;
			const root = owned ??= this.model.nativeSnapshot().root;
			const previous = this.directory ? { index: this.directory, root: this.saved.value?.root, slots: this.hasPendingTiles ? this.tiles?.slots : undefined } : undefined;
			const encoded = { document: snapshot, root };
			reserved.check();
			await this.files.createDirectory(resource);
			await this.files.createDirectory(resource.joinPathSegment('assets'));
			await writeCanvasMedia(this.files, resource, snapshot, this.importedMedia ?? (version => this.mediaSource(version)), reserved.check, this.lifetime.signal);
			if (this.importedMedia) {
				const media = new CanvasPackageMedia(this.files, resource, this.lifetime.signal);
				await media.open(snapshot);
				this.packageMedia = media;
				this.media = media.bytes;
				this.importedMedia = undefined;
			}
			const result = await writeCanvasPackage(this.files, resource, encoded, canvasDocumentName(snapshot, this.kind), expectedRevision, reserved.check, previous, reserved.lease);
			if (this.isDisposed) return;
			reserved.adopt();
			this.file = { resource, revision: result.revision };
			this.labelChange.fire();
			this.setExternalChange(false);
			await this.rememberDocument();
			if (this.isDisposed) return;
			this.directory = result.index;
			if (this.tiles) {
				const sameFile = (result.index.tiles || result.index.ranges) && result.index.blocks.length === this.tiles.index.blocks.length;
				this.tiles = sameFile ? this.tiles.committed(result.index, result.revision) : undefined;
			}
			this.saved.value = this.model.checkpoint({ document: snapshot, root });
			owned = undefined;
			this.autoSaveError = false;
			this.changeEmitter.fire({ autoSave: true });
		} catch (error) {
			if (error instanceof FileRevisionConflictError && this.file) this.setExternalChange(true);
			this.autoSaveError = true;
			this.changeEmitter.fire({ message: this.saveStatus, autoSave: true });
		} finally {
			owned?.free();
			this.savingTiles = false;
			this.isFileOperationRunning = false;
			if (!this.isDisposed && this.viewport) this.setViewport(this.viewport, this.selected);
			if (!this.isDisposed) { this.changeEmitter.fire({ autoSave: true }); }
		}
	}

	private scheduleAutoSave(): void {
		if (!this.automaticallySaves || this.isReadOnly || this.restoring || this.restoreFailed || this.isDisposed) { return; }
		this.autoSaveTimer.value = disposableWindowTimeout(mainWindow, () => {
			this.autoSaveTimer.clear();
			void this.flushAutoSave();
		}, 250);
	}

	/** Reconcile the saved revision before resuming after a disconnect or owner handoff. */
	public async releaseWriteAccess(): Promise<void> {
		if (this.isDisposed || !this.access.coordinated) return;
		await this.ready;
		if (this.isDisposed || this.isReadOnly || this.restoreFailed || !await this.flushAutoSave()) return;
		if (!this.isDisposed && this.file && !this.isDirty && !this.isFileOperationRunning) this.access.suspend();
	}

	public retryWriteAccess(): Promise<void> {
		if (!this.isReadOnly || this.isDisposed || !this.file) return Promise.resolve();
		return this.recovery ??= this.recoverOwnership().finally(() => { this.recovery = undefined; });
	}

	private async recoverOwnership(): Promise<void> {
		await this.ready;
		await this.autoSavePromise;
		const file = this.file;
		if (!file || this.isDisposed || !this.isReadOnly || this.isFileOperationRunning) return;
		const previousStatus = this.saveStatus;
		try {
			using reserved = await this.access.reserve(file.resource);
			if (!reserved.lease?.valid) return;
			const latest = await this.files.readFile(file.resource.joinPathSegment('manifest.json'));
			if (this.isDisposed || this.file !== file) return;
			reserved.check();
			if (latest.revision !== file.revision) {
				if (this.isDirty) { this.setExternalChange(true); return; }
				const { document: next, page, directory, tiles } = await readCanvasPackage(this.files, this.cache, latest, this.lifetime.signal, this.viewport);
				if (this.isDisposed || this.file !== file || this.isDirty) return;
				if (next.documentId !== this.model.value.documentId || next.mode !== this.mode) throw versionConflict();
				const media = new CanvasPackageMedia(this.files, file.resource, this.lifetime.signal);
				await media.open(next);
				if (this.isDisposed || this.file !== file || this.isDirty) return;
				reserved.check();
				this.model.replace(next, () => {
					this.file = { resource: file.resource, revision: latest.revision };
					this.nativePage = page;
					this.tiles = tiles;
					this.directory = directory;
					this.packageMedia = media;
					this.media = media.bytes;
					this.saved.value = this.model.checkpoint();
					reserved.adopt();
				});
			} else {
				reserved.adopt();
			}
			this.setExternalChange(false);
			if (this.isDirty || this.autoSaveError) this.scheduleAutoSave();
		} catch {
			// Keep the current projection and its backup available for a later retry.
		} finally {
			if (!this.isDisposed && (!this.isReadOnly || this.saveStatus !== previousStatus)) {
				this.labelChange.fire();
				this.changeEmitter.fire({ message: this.saveStatus });
			}
		}
	}

	/** Pin the accepted tool root before listeners can submit another user edit. */
	public async commitToolEdit(write: CanvasWrite, media: ReadonlyMap<string, Uint8Array>): Promise<string> {
		let content: string | undefined;
		this.model.commitEdit(write, undefined, () => {
			this.installMedia(media);
			content = this.model.serialized;
			this.pinnedSave = this.model.nativeSnapshot();
		});
		if (content === undefined) return this.model.serialized;
		if (!await this.flushAutoSave()) throw new Error(this.saveStatus);
		return content;
	}

	/** Drain edits made during an asynchronous write before allowing shutdown or document replacement. */
	public async flushAutoSave(): Promise<boolean> {
		this.autoSaveTimer.clear();
		await this.ready;
		if (this.isDisposed) { return false; }
		if (this.isReadOnly) {
			if (!this.isDirty && !this.autoSaveError) return true;
			await this.retryWriteAccess();
			if (this.isReadOnly || this.isDisposed) return false;
		}
		if (this.restoreFailed) {
			const active = this.artifact?.resource.toString() ?? readActiveCanvasDocument(this.storage, this.activeDocumentKey, this.draftHome);
			if (active) { await this.restoreAutoSavedDocument(active); }
			if (this.restoreFailed) { return false; }
		}
		if (this.autoSavePromise) { return this.autoSavePromise; }
		if (!this.automaticallySaves || this.isDisposed) { return !this.isDirty; }
		const operation = async (): Promise<boolean> => {
			while (this.fileOperation) { await this.fileOperation.p; }
			while (!this.isDisposed && !this.isReadOnly && this.automaticallySaves && (this.pinnedSave || this.isDirty || this.autoSaveError)) {
				this.autoSaveRunning = true;
				const resource = this.file?.resource ?? this.artifact?.resource ?? URI.joinPath(this.draftHome, this.model.value.documentId);
				const pinned = this.pinnedSave;
				this.pinnedSave = undefined;
				await this.persistDocument(resource, pinned);
				this.autoSaveRunning = false;
				if (this.autoSaveError) { return false; }
			}
			return !this.isDisposed && !this.isDirty;
		};
		this.autoSavePromise = operation().finally(() => {
			this.autoSaveRunning = false;
			this.autoSavePromise = undefined;
			if (!this.isDisposed) { this.changeEmitter.fire({ autoSave: true }); }
		});
		return this.autoSavePromise;
	}

	private async rememberDocument(): Promise<void> {
		// Individual artifacts retain their own file identity instead of Design's mode restore target.
		if (this.artifact || !this.automaticallySaves || !this.file) { return; }
		this.storage.store(this.activeDocumentKey, this.file.resource.toString(), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		await this.storage.flush();
	}

	private async restoreAutoSavedDocument(active: string): Promise<void> {
		this.restoring = true;
		this.changeEmitter.fire({});
		try {
			const resource = URI.parse(active, true);
			await this.readDocument(resource);
			this.restoreFailed = false;
		} catch {
			// Keep the pointer and original package intact; a failed read must never create a replacement draft.
			this.restoreFailed = true;
		} finally {
			this.restoring = false;
			if (!this.isDisposed) { this.changeEmitter.fire({ message: this.saveStatus }); }
		}
	}

	/** Publish a portable, immutable version through the same local/remote workspace file service. */
	private setExternalChange(value: boolean): void {
		if (this.externalChange !== value) { this.externalChange = value; this.externalChangeEmitter.fire(); }
	}

	private async checkExternalChange(): Promise<void> {
		const file = this.file;
		if (!file || this.isFileOperationRunning || this.restoring || this.isDisposed) { return; }
		const version = this.externalCheckVersion;
		const isCurrent = () => !this.isDisposed && this.file === file && this.externalCheckVersion === version;
		try {
			const read = await this.files.readFile(file.resource.joinPathSegment('manifest.json'));
			if (isCurrent()) { this.setExternalChange(read.revision !== file.revision); }
		} catch (error) {
			if (!isCurrent()) return;
			if (error instanceof FileNotFoundError) { this.setExternalChange(true); }
			else { await this.dialogs.error(localize('sessions.design.checkFileFailed', 'Could not check the saved design for external changes.'), String(error)); }
		}
	}
}
