import type { CanvasAsset } from '../common/model/canvasDocument.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { registerUntitledArtifact, resolveUntitledArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { getArtifactDraftHome } from '../../artifact/browser/artifactStorage.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import type { URI } from '../../../../base/common/uri.js';
import { FileKind, FileNotFoundError, IFileService } from '../../../../platform/files/common/files.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import { canvasModes, legacySitesResource, type CanvasKind } from '../common/canvasKinds.js';
import type { CanvasShape } from '../common/model/canvasDocument.js';

/**
 * The window owns working copies independently of tab visibility and editor instances.
 * Standalone workspaces retain one document per mode, saved artifacts have their own URI.
 */
export interface ICanvasWorkingCopyService {
	readonly managedDocuments: readonly CanvasWorkingCopy[];
	readonly artifactDocuments: IObservable<ReadonlyMap<string, CanvasWorkingCopy>>;
	resolve(resource: URI): Promise<CanvasWorkingCopy | undefined>;
	resolveArtifactDocument(id: string): Promise<CanvasWorkingCopy | undefined>;
	getDocument(mode: ArtifactWorkspaceId): CanvasWorkingCopy;
	loadArtifactDocuments(): Promise<void>;
	createArtifactDocument(kind: CanvasKind, shapes: readonly CanvasShape[], title?: string, assets?: readonly CanvasAsset[], media?: ReadonlyMap<string, Uint8Array>, id?: string): CanvasWorkingCopy;
	deleteArtifactDocument(document: CanvasWorkingCopy): Promise<void>;
}

export const ICanvasWorkingCopyService = createServiceIdentifier<ICanvasWorkingCopyService>('artifactCanvasWorkingCopyService');

export class CanvasWorkingCopyService extends Disposable implements ICanvasWorkingCopyService {
	private readonly documents = new Map<ArtifactWorkspaceId | typeof legacySitesResource, CanvasWorkingCopy>();
	private readonly artifacts = observableValue<ReadonlyMap<string, CanvasWorkingCopy>>(this, new Map());
	private readonly artifactLifetimes = this._register(new DisposableMap<string, DisposableStore>());
	public readonly artifactDocuments: IObservable<ReadonlyMap<string, CanvasWorkingCopy>> = this.artifacts;
	private readonly draftHome: URI;
	private artifactLoading: Promise<void> | undefined;
	public get managedDocuments(): readonly CanvasWorkingCopy[] {
		return [...this.documents.values(), ...this.artifacts.get().values()];
	}

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IWorkingCopyService private readonly workingCopies: IWorkingCopyService,
		@ILifecycleService lifecycle: ILifecycleService,
		@IFileService private readonly files: IFileService,
		@ILogService private readonly log: ILogService,
		@IStorageService private readonly storage: IStorageService,
		@IUserDataProfileService profiles: IUserDataProfileService,
	) {
		super();
		this.draftHome = getArtifactDraftHome(profiles.currentProfile.location);
		// Browser reload cannot wait for the final asynchronous write.
		this._register(addDisposableListener(mainWindow, 'beforeunload', (event: BeforeUnloadEvent) => {
			if (!lifecycle.willShutdown && this.managedDocuments.some(document =>
				document.artifactKind ? document.isDirty || document.needsSaveRetry : !document.automaticallySaves && document.isDirty
			)) {
				event.preventDefault();
				event.returnValue = '';
			}
		}));
		this._register(addDisposableListener(mainWindow, 'pagehide', () => {
			for (const document of this.managedDocuments) {
				if (document.automaticallySaves) { void document.flushAutoSave(); }
			}
		}));
		if (lifecycle.registerWindowReuseBlocker) {
			this._register(lifecycle.registerWindowReuseBlocker(() => this.managedDocuments.some(document =>
				document.isDirty || document.needsSaveRetry || document.isRestoring || document.isBusy)));
		}
		this._register(lifecycle.onBeforeShutdown(event => event.veto(this.confirmDiscard(), 'unsavedArtifacts')));
		this._register(lifecycle.onWillShutdown(event => event.join(async () => {
			for (const document of this.managedDocuments) {
				if (document.automaticallySaves && !(await document.flushAutoSave())) { throw new Error(document.saveStatus); }
			}
		}, 'Artifacts automatic save', () => this.managedDocuments.every(document => !document.automaticallySaves || (!document.isDirty && !document.needsSaveRetry && !document.isRestoring)))));
	}

	public async resolve(resource: URI): Promise<CanvasWorkingCopy | undefined> {
		if (resource.scheme !== 'ash-artifacts') { return undefined; }
		const [, kind, id] = resource.path.split('/');
		const mode = kind === legacySitesResource ? legacySitesResource : Object.values(ArtifactWorkspaceId).find(mode => mode === kind);
		const document = id ? await this.resolveArtifactDocument(id) : mode && this.getDocument(mode);
		return document?.resource.toString() === resource.toString() ? document : undefined;
	}

	public async resolveArtifactDocument(id: string): Promise<CanvasWorkingCopy | undefined> {
		if (!this.artifacts.get().has(id)) { await this.loadArtifactDocuments(); }
		return this.artifacts.get().get(id);
	}

	public loadArtifactDocuments(): Promise<void> {
		return this.artifactLoading ??= this.restoreArtifactDocuments().catch(error => {
			this.artifactLoading = undefined;
			this.log.error('artifacts', 'Failed to load canvas artifacts', error);
		});
	}

	private async restoreArtifactDocuments(): Promise<void> {
		for (const kind of Object.keys(canvasModes) as CanvasKind[]) {
			await this.restoreArtifactKind(kind);
		}
	}

	private async restoreArtifactKind(kind: CanvasKind): Promise<void> {
		const entries = await this.files.readDirectory(this.draftHome.joinPathSegment(kind)).catch(error => {
			if (error instanceof FileNotFoundError) { return []; }
			throw error;
		});
		for (const entry of entries) {
			if (this.isDisposed) { return; }
			const id = entry.name.slice(0, -'.ash-design'.length);
			if (entry.kind !== FileKind.Directory || !entry.name.endsWith('.ash-design') || !isUUID(id) || this.artifacts.get().has(id)) { continue; }
			const document = this.instantiation.createInstance(CanvasWorkingCopy, { kind, id, resource: entry.resource });
			await document.ready;
			if (this.isDisposed || document.needsSaveRetry || this.artifacts.get().has(id)) {
				if (document.needsSaveRetry) { this.log.warn('artifacts', 'Failed to restore canvas artifact', entry.resource.toString()); }
				document.dispose();
				continue;
			}
			this.addArtifactDocument(id, document);
		}
	}

	public createArtifactDocument(kind: CanvasKind, shapes: readonly CanvasShape[], title?: string, assets?: readonly CanvasAsset[], media?: ReadonlyMap<string, Uint8Array>, id = generateUuid()): CanvasWorkingCopy {
		if (!isUUID(id) || this.artifacts.get().has(id)) throw new Error('Invalid or duplicate canvas document ID');
		const resource = this.draftHome.joinPathSegment(kind).joinPathSegment(`${id}.ash-design`);
		const document = this.instantiation.createInstance(CanvasWorkingCopy, { kind, id, resource, shapes, title, assets, media });
		this.addArtifactDocument(id, document);
		if (!shapes.length) registerUntitledArtifact(this.storage, document.resource, () => {
			if (document.isDirty || document.isBusy || document.needsSaveRetry || document.savedRevision) return false;
			this.forget(id);
			return true;
		});
		return document;
	}

	private addArtifactDocument(id: string, document: CanvasWorkingCopy): void {
		const lifetime = this.artifactLifetimes.set(id, new DisposableStore());
		let title = document.name;
		let saved = !!document.savedRevision;
		const updateTitle = () => {
			if (document.name === title && saved === !!document.savedRevision) { return; }
			saved = !!document.savedRevision;
			if (saved) resolveUntitledArtifact(this.storage, document.resource, true);
			title = document.name;
			this.artifacts.set(new Map(this.artifacts.get()), undefined);
		};
		lifetime.add(document.onDidChangeLabel(updateTitle));
		lifetime.add(document.onDidChangeContent(updateTitle));
		lifetime.add(this.workingCopies.register(document));
		lifetime.add(this.workingCopies.registerAutoSave(document));
		lifetime.add(document);
		this.artifacts.set(new Map(this.artifacts.get()).set(id, document));
	}

	private forget(id: string): void {
		const remaining = new Map(this.artifacts.get());
		remaining.delete(id);
		this.artifacts.set(remaining, undefined);
		this.artifactLifetimes.deleteAndDispose(id);
	}

	public async deleteArtifactDocument(document: CanvasWorkingCopy): Promise<void> {
		const id = document.model.value.documentId;
		if (this.artifacts.get().get(id) !== document) return;
		await document.deleteManagedArtifact(() => {
			this.forget(id);
			resolveUntitledArtifact(this.storage, document.resource, false);
		});
	}

	public getDocument(mode: ArtifactWorkspaceId | typeof legacySitesResource): CanvasWorkingCopy {
		let document = this.documents.get(mode);
		if (!document) {
			document = this._register(this.instantiation.createInstance(CanvasWorkingCopy, mode));
			this._register(this.workingCopies.register(document));
			this._register(this.workingCopies.registerAutoSave(document));
			this.documents.set(mode, document);
		}
		return document;
	}

	private async confirmDiscard(): Promise<boolean> {
		for (const document of this.managedDocuments) {
			if (await document.confirmDiscard()) { return true; }
		}
		return false;
	}
}
