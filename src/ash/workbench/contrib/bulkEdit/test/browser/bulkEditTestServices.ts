import { WorkingCopyFileService } from '../../../../services/workingCopy/common/workingCopyFileService.js';
import type { IWorkingCopyService } from '../../../../services/workingCopy/common/workingCopyService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import type { IFileService } from '../../../../../platform/files/common/files.js';
import { TestUriIdentityServices } from '../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { createTestFileService } from '../../../../test/common/testEditorServices.js';
import { type IFileSystemProvider, type IFileWriteOptions, type IFileWriteResult, FileSystemProviderCapabilities } from '../../../../../platform/files/common/files.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { BrowserTextModelService } from '../../../../services/textmodelResolver/browser/browserTextModelService.js';
import { BrowserWorkingCopyService } from '../../../../services/workingCopy/browser/browserWorkingCopyService.js';
import type { TextResourceChangeEvent, TextResourceContent, TextResourceResolveRequest, TextResourceSaveRequest, ITextResourceStore } from '../../../../services/textmodelResolver/common/textResourceStore.js';
import { FileKind, FileNotFoundError, FileRevisionConflictError, type FileDeleteMode, type FileExistingTargetBehavior, type FileMissingTargetBehavior } from '../../../../../platform/files/common/files.js';
import { BulkEditService } from '../../browser/bulkEditService.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import type { IDialogService, IConfirmationDialogOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import type { IEditorService } from '../../../../services/editor/common/editorService.js';

export class TestEditorService implements IEditorService {
	declare readonly _serviceBrand: undefined;
	public readonly onDidActiveEditorChange = Event.None;
	public readonly onDidVisibleEditorsChange = Event.None;
	public readonly activeEditor = undefined;
	public readonly activeEditorPane = undefined;
	public readonly visibleEditors = [];
	public readonly visibleEditorPanes = [];
	public readonly opened: IResourceEditorInput[] = [];
	public async openEditor(input: IResourceEditorInput): Promise<undefined> {
		this.opened.push(input);
	}
	public focusActiveEditor(): void { }
	public async save() { return { success: true, editors: [] }; }
	public async saveAll() { return { success: true, editors: [] }; }
}

export class TestDialogService implements IDialogService {
	declare readonly _serviceBrand: undefined;
	public readonly onWillShowDialog = Event.None;
	public readonly onDidShowDialog = Event.None;
	public confirmed = true;
	public readonly confirmations: IConfirmationDialogOptions[] = [];
	public readonly errors: string[] = [];
	public async confirm(options: IConfirmationDialogOptions) { this.confirmations.push(options); return { confirmed: this.confirmed }; }
	public async info(): Promise<void> { }
	public async warn(): Promise<void> { }
	public async error(message: string): Promise<void> { this.errors.push(message); }
	public async prompt<T>(): Promise<{ result?: T; }> { return {}; }
	public async input() { return { confirmed: false }; }
	public async about(): Promise<void> { }
}

export class BulkEditTestServices extends Disposable {
	declare readonly _serviceBrand: undefined;
	private readonly uriIdentityServices = this._register(new TestUriIdentityServices());
	public readonly store: MemoryResourceStore;
	public readonly models: BrowserTextModelService;
	public readonly workingCopies = this._register(this.uriIdentityServices.createInstance(BrowserWorkingCopyService));
	public readonly files: MemoryFileService;
	public readonly service: BulkEditService;
	public readonly workingCopyFiles: WorkingCopyFileService;
	public readonly configuration = this._register(new InMemoryConfigurationService());
	public readonly dialogs = new TestDialogService();
	constructor(resources: readonly (readonly [URI, string])[]) {
		super();
		this.store = this._register(new MemoryResourceStore(resources));
		this.models = this._register(this.uriIdentityServices.createInstance(BrowserTextModelService, this.store, {}));
		this.files = new MemoryFileService(resources);
		const files = this._register(createTestFileService(this.files));
		this.workingCopyFiles = this._register(createTestWorkingCopyFileService(this.uriIdentityServices, this.workingCopies, files));
		this.service = this._register(new BulkEditService(this.models, this.workingCopies, files, this.configuration, this.dialogs, this.workingCopyFiles));
	}
}

export function createTestWorkingCopyFileService(services: TestUriIdentityServices, copies: IWorkingCopyService, files: IFileService): WorkingCopyFileService {
	return new WorkingCopyFileService(copies, services.get(IUriIdentityService), files);
}

export class MemoryResourceStore implements ITextResourceStore {
	public failNextSave: Error | undefined;
	private readonly changes = new Emitter<TextResourceChangeEvent>();
	readonly onDidChange = this.changes.event;
	readonly saved: string[] = [];
	private readonly resources = new Map<string, { text: string; revision: number; }>();

	constructor(resources: readonly (readonly [URI, string])[]) {
		for (const [resource, text] of resources) this.resources.set(resource.toString(), { text, revision: 1 });
	}

	text(resource: URI): string {
		return this.require(resource).text;
	}

	async resolve(request: TextResourceResolveRequest): Promise<TextResourceContent> {
		const entry = this.resources.get(request.resource.toString());
		if (!entry && request.bootstrapText !== undefined) return { resource: request.resource, text: request.bootstrapText, revision: undefined };
		if (!entry) throw new Error(`Unknown resource ${request.resource.toString()}`);
		return { resource: request.resource, text: entry.text, revision: String(entry.revision) };
	}

	async save(request: TextResourceSaveRequest): Promise<{ readonly revision: string; }> {
		if (this.failNextSave) {
			const error = this.failNextSave;
			this.failNextSave = undefined;
			throw error;
		}
		let entry = this.resources.get(request.resource.toString());
		if (!entry) {
			entry = { text: '', revision: 0 };
			this.resources.set(request.resource.toString(), entry);
		}
		entry.text = request.text;
		entry.revision += 1;
		this.saved.push(request.resource.toString());
		return { revision: String(entry.revision) };
	}

	dispose(): void {
		this.changes.dispose();
	}

	[Symbol.dispose](): void {
		this.dispose();
	}

	private require(resource: URI): { text: string; revision: number; } {
		const entry = this.resources.get(resource.toString());
		if (!entry) throw new Error(`Unknown resource ${resource.toString()}`);
		return entry;
	}
}

export class MemoryFileService implements IFileSystemProvider {
	declare readonly _serviceBrand: undefined;
	readonly onDidChangeFileSystemProviderRegistrations = Event.None;
	public readonly capabilities = FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.FileFolderCopy | FileSystemProviderCapabilities.PathCaseSensitive;
	public readonly onDidChangeCapabilities = Event.None;
	public watch(): IDisposable { return Disposable.None; }

	readonly onDidChangeFiles = Event.None;
	private readonly resources = new Map<string, Uint8Array>();
	failRename = false;

	constructor(resources: readonly (readonly [URI, string])[]) {
		for (const [resource, text] of resources) this.resources.set(resource.toString(), new TextEncoder().encode(text));
	}

	has(resource: URI): boolean { return this.resources.has(resource.toString()); }
	text(resource: URI): string { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(this.bytes(resource)); }
	private bytes(resource: URI): Uint8Array {
		const bytes = this.resources.get(resource.toString());
		if (!bytes) throw new FileNotFoundError(resource);
		return bytes;
	}
	async stat(resource: URI) { return { resource, kind: FileKind.File, sizeBytes: this.bytes(resource).length, readonly: false, modifiedAtMillis: undefined }; }
	async readDirectory(): Promise<readonly never[]> { return []; }
	async readFile(resource: URI) { const bytes = this.bytes(resource).slice(); return { resource, bytes, revision: bytes.join(',') }; }
	public async writeFile(resource: URI, bytes: Uint8Array, options: IFileWriteOptions): Promise<IFileWriteResult> {
		if (this.has(resource) ? !options.overwrite : !options.create) throw new Error('FileSystemOperationFailed');
		if (options.expectedRevision !== undefined && (await this.readFile(resource)).revision !== options.expectedRevision) throw new Error('File changed');
		this.resources.set(resource.toString(), bytes.slice());
		return { stat: await this.stat(resource), revision: bytes.join(',') };
	}
	async createFile(resource: URI, existing: FileExistingTargetBehavior) {
		if (this.has(resource)) {
			if (existing === 'error') throw new Error('FileSystemOperationFailed');
			if (existing === 'ignore') return this.stat(resource);
		}
		this.resources.set(resource.toString(), new Uint8Array());
		return this.stat(resource);
	}
	async createDirectory(): Promise<never> { throw new Error('Workspace edit tests do not create directories'); }
	async copy(): Promise<void> { throw new Error('Copy is not used in this test'); }
	async rename(source: URI, target: URI, existing: FileExistingTargetBehavior): Promise<void> {
		if (this.failRename) throw new Error('injected rename failure');
		const sourceBytes = this.bytes(source);
		if (this.has(target)) {
			if (existing === 'error') throw new Error('FileSystemOperationFailed');
			if (existing === 'ignore') return;
		}
		this.resources.delete(source.toString());
		this.resources.set(target.toString(), sourceBytes);
	}
	async delete(resource: URI, missing: FileMissingTargetBehavior, _mode: FileDeleteMode): Promise<void> {
		if (!this.resources.delete(resource.toString()) && missing === 'error') throw new Error('FileSystemOperationFailed');
	}
	async deleteFileIfUnchanged(resource: URI, expectedRevision: string): Promise<void> {
		if (this.bytes(resource).join(',') !== expectedRevision) {
			throw new FileRevisionConflictError(resource);
		}
		this.resources.delete(resource.toString());
	}
}
