import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { registerUntitledArtifact, resolveUntitledArtifact } from '../../../common/untitledArtifact.js';
import { getArtifactDraftHome } from '../../artifact/browser/artifactStorage.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid, isUuid } from '../../../../base/common/uuid.js';
import type { URI } from '../../../../base/common/uri.js';
import { FileKind, FileNotFoundError, IFileService } from '../../../../platform/files/common/files.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import type { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import { canvasModes, type CanvasKind } from '../common/canvasKinds.js';
import type { CanvasShape } from '../common/model/canvasDocument.js';

export const ARTIFACT_CANVAS_LAYERS_CONTAINER_ID = 'workbench.sessions.sidebar.designLayers';

/** Each mode retains its document; panels borrow the active canvas's selection and components. */
export interface ICanvasEditorService {
	readonly activeEditor: IObservable<CanvasEditorWidget | undefined>;
	readonly artifactDocuments: IObservable<ReadonlyMap<string, CanvasWorkingCopy>>;
	getDocument(mode: ArtifactWorkspaceId): CanvasWorkingCopy;
	loadArtifactDocuments(): Promise<void>;
	createArtifactDocument(kind: CanvasKind, shapes: readonly CanvasShape[], title?: string): CanvasWorkingCopy;
	deleteArtifactDocument(document: CanvasWorkingCopy): Promise<void>;
	setActiveEditor(editor: CanvasEditorWidget | undefined): void;
}

export const ICanvasEditorService = createServiceIdentifier<ICanvasEditorService>('artifactCanvasEditorService');

export class CanvasEditorService extends Disposable implements ICanvasEditorService {
	private readonly documents = new Map<ArtifactWorkspaceId, CanvasWorkingCopy>();
	private readonly artifacts = observableValue<ReadonlyMap<string, CanvasWorkingCopy>>(this, new Map());
	private readonly artifactLifetimes = this._register(new DisposableMap<string, DisposableStore>());
	public readonly artifactDocuments: IObservable<ReadonlyMap<string, CanvasWorkingCopy>> = this.artifacts;
	private readonly draftHome: URI;
	private artifactLoading: Promise<void> | undefined;
	private get managedDocuments(): readonly CanvasWorkingCopy[] {
		return [...this.documents.values(), ...this.artifacts.get().values()];
	}
	private readonly active = observableValue<CanvasEditorWidget | undefined>(this, undefined);
	public readonly activeEditor: IObservable<CanvasEditorWidget | undefined> = this.active;
	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IWorkingCopyService private readonly workingCopies: IWorkingCopyService,
		@ILifecycleService private readonly lifecycle: ILifecycleService,
		@IFileService private readonly files: IFileService,
		@ILogService private readonly log: ILogService,
		@IStorageService private readonly storage: IStorageService,
		@IUserDataProfileService profiles: IUserDataProfileService,
	) {
		super();
		this.draftHome = getArtifactDraftHome(profiles.currentProfile.location);
		// Browser reload cannot wait for the final asynchronous write.
		this._register(addDisposableListener(mainWindow, 'beforeunload', (event: BeforeUnloadEvent) => {
			if (!this.lifecycle.willShutdown && [...this.artifacts.get().values()].some(document => document.isDirty || document.needsSaveRetry)) {
				event.preventDefault();
				event.returnValue = '';
			}
		}));
		this._register(lifecycle.onBeforeShutdown(event => event.veto(this.confirmDiscard(), 'unsavedArtifacts')));
		this._register(lifecycle.onWillShutdown(event => event.join(async () => {
			for (const document of this.managedDocuments) {
				if (document.automaticallySaves && !(await document.flushAutoSave())) { throw new Error(document.saveStatus); }
			}
		}, 'Artifacts automatic save', () => this.managedDocuments.every(document => !document.automaticallySaves || (!document.isDirty && !document.needsSaveRetry && !document.isRestoring)))));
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
			if (entry.kind !== FileKind.Directory || !entry.name.endsWith('.ash-design') || !isUuid(id) || this.artifacts.get().has(id)) { continue; }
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

	public createArtifactDocument(kind: CanvasKind, shapes: readonly CanvasShape[], title?: string): CanvasWorkingCopy {
		const id = generateUuid();
		const resource = this.draftHome.joinPathSegment(kind).joinPathSegment(`${id}.ash-design`);
		const document = this.instantiation.createInstance(CanvasWorkingCopy, { kind, id, resource, shapes, title });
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
	public getDocument(mode: ArtifactWorkspaceId): CanvasWorkingCopy {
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
	public setActiveEditor(editor: CanvasEditorWidget | undefined): void { this.active.set(editor); }
	protected override disposeCore(): void { this.active.set(undefined); super.disposeCore(); }
}
