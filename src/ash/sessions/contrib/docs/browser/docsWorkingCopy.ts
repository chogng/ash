import { isUntitledArtifact, registerUntitledArtifact, resolveUntitledArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import type { IStorageService } from '../../../../platform/storage/common/storage.js';
import { dirname, extUri } from '../../../../base/common/resources.js';
import { isRecord } from '../../../../base/common/types.js';
import type { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { FileNotFoundError, IFileService } from '../../../../platform/files/common/files.js';
import type { IWorkingCopy } from '../../../../workbench/services/workingCopy/common/workingCopy.js';
import type { ArtifactDocumentEdit } from '../../../../platform/agentHost/common/appServerApi.js';
import { DOCX_CONTENT_TYPE, DOCX_MAX_BYTES as limit, DOCS_EDITOR_ID, isDocsResource, isLocalDocx } from '../common/docs.js';
import { TextModel } from '../../../../editor/common/model/textModel.js';
import { documentEditRanges, changedText, DocsDocument } from './docsDocument.js';
import { exportDocsDocument, projectDocsPackage } from './docsImportExport.js';
import { readDraftSource } from './docsWriter.js';

export async function documentBytes(services: IInstantiationService, resource: URI, signal: AbortSignal, duplicate = false) {
	const working = services.get(IWorkingCopyService).get(resource).find(copy => copy.isDirty);
	return working instanceof DocsWorkingCopy ? working.serialize(signal, duplicate)
		: working?.backupKind === 'text' ? new TextEncoder().encode(working.backup())
			: (await services.get(IFileService).readFileBytes(resource, { size: limit })).bytes;
}

/** Resolve a card without opening an editor. Unsaved text takes precedence over the file. */
export async function readDocsSource(services: IInstantiationService, resource: URI, owner: Document, signal: AbortSignal): Promise<string> {
	const working = services.get(IWorkingCopyService).get(resource).find(copy => copy.isDirty);
	if (working instanceof DocsWorkingCopy) return working.model.getValue();
	if (working?.backupKind === 'text') return working.backup();
	const files = services.get(IFileService);
	if (!isDocsResource(resource)) return (await files.readFile(resource)).content;
	const profile = services.get(IUserDataProfileService).currentProfile.location;
	const { bytes } = await files.readFileBytes(resource, { size: limit });
	return (await decodeDocsDocument(bytes, extUri.isEqualOrParent(resource, profile), owner, signal)).source;
}

function fileChanged(): Error {
	return new Error(localize({ bundle: 'ash.docs', key: 'docxChanged' }, 'The file changed outside Ash. Reload it or save a separate copy.'));
}

interface WordInput {
	readonly source: string;
	readonly protectedDocument: boolean;
	/** Connected files retain the original package, including parts Arkdown cannot represent. */
	readonly original?: Uint8Array;
}

export async function decodeDocsDocument(bytes: Uint8Array, managed: boolean, owner: Document, signal: AbortSignal): Promise<WordInput> {
	const document = await DocsDocument.open(bytes, owner, signal);
	signal.throwIfAborted();
	if (managed) {
		const draft = readDraftSource(document.pkg);
		if (draft !== undefined) return { source: draft, protectedDocument: document.protectedDocument };
		try {
			const source = await projectDocsPackage(document.pkg, owner, signal);
			return { source, protectedDocument: document.protectedDocument };
		} catch {
			signal.throwIfAborted();
			// A validated Word package with fields or revisions still supports paragraph patches.
		}
	}
	return { source: document.text, protectedDocument: document.protectedDocument, original: bytes };
}

/** Arkdown owns all edits and undo. OOXML is decoded on open and encoded at the persistence boundary. */
export class DocsWorkingCopy extends Disposable implements IWorkingCopy {
	readonly typeId = DOCS_EDITOR_ID;
	readonly backupKind = 'structuredDocument';
	readonly backupContentType = DOCX_CONTENT_TYPE;
	private readonly dirty = this._register(new Emitter<void>());
	private readonly external = this._register(new Emitter<void>());
	private readonly content = this._register(new Emitter<void>());
	readonly onDidChangeDirty = this.dirty.event;
	readonly onDidChangeExternalChange = this.external.event;
	readonly onDidChangeContent = this.content.event;

	readonly model: TextModel;
	private baseline: number;
	private wasDirty = false;
	private changed = false;
	private generation = generateUuid();
	private pendingSave: Promise<void> | undefined;
	private checkId = 0;
	private readonly lifetime = new AbortController();

	private constructor(
		readonly resource: URI,
		private readonly files: IFileService,
		private readonly owner: Document,
		private revision: string,
		private input: WordInput,
		private readonly managed: boolean,
		private readonly fileReadonly: boolean,
	) {
		super();
		this.model = this._register(new TextModel(input.source));
		this.baseline = this.model.getAlternativeVersionId();
		this._register(this.model.onDidChangeContent(() => {
			this.updateDirty();
			this.content.fire();
		}));
		this._register(files.watch(resource));
		this._register(files.onDidChangeFiles(event => {
			if (event.contains(resource)) void this.checkDisk();
		}));
	}

	static async open(resource: URI, files: IFileService, owner: Document, signal: AbortSignal, managed = !isLocalDocx(resource), storage?: IStorageService, recovery?: string): Promise<DocsWorkingCopy> {
		if (!isDocsResource(resource)) throw new TypeError(localize('document.output.unsupportedInput', 'The selected file format is not supported by this document provider.'));
		if (managed && storage && recovery && !isUntitledArtifact(storage, resource)) {
			const backup: unknown = JSON.parse(recovery);
			if (isRecord(backup) && backup.revision === '' && typeof backup.source === 'string' && backup.source.length <= limit) {
				try { await files.stat(resource); }
				catch (error) {
					if (!(error instanceof FileNotFoundError)) throw error;
					registerUntitledArtifact(storage, resource, () => true);
				}
			}
		}
		if (managed && storage && isUntitledArtifact(storage, resource)) {
			signal.throwIfAborted();
			const copy = new DocsWorkingCopy(resource, files, owner, '', { source: '', protectedDocument: false }, true, false);
			copy.draftStorage = storage;
			return copy;
		}
		const [stat, data] = await Promise.all([files.stat(resource), files.readFileBytes(resource, { size: limit })]);
		signal.throwIfAborted();
		const input = await decodeDocsDocument(data.bytes, managed, owner, signal);
		signal.throwIfAborted();
		return new DocsWorkingCopy(resource, files, owner, data.revision, input, managed, stat.readonly);
	}

	get supportsVersions(): boolean { return this.managed && !this.input.original; }

	static async versionSource(bytes: Uint8Array, owner: Document, signal: AbortSignal): Promise<string> {
		const input = await decodeDocsDocument(bytes, true, owner, signal);
		if (input.original) throw fileChanged();
		return input.source;
	}

	async restoreVersion(version: string, source: string): Promise<void> {
		if (this.isDisposed || this.changed || this.isReadonly || !this.supportsVersions || this.editVersion !== version) throw fileChanged();
		this.model.applyOperations([{ range: this.model.getRangeAt(0, this.model.getValue().length), text: source }]);
		await this.save(this.lifetime.signal);
	}

	private draftStorage?: IStorageService;
	get isDirty(): boolean { return this.model.getAlternativeVersionId() !== this.baseline && (!!this.revision || !!this.model.getValue().trim()); }
	get hasExternalChange(): boolean { return this.changed; }
	get isReadonly(): boolean { return this.fileReadonly || this.input.protectedDocument; }
	// A clean managed draft can be reopened by its creating turn without changing the saved revision.
	get savedRevision(): string { return this.revision; }
	get editVersion(): string { return this.generation + '/' + this.model.getVersionId(); }

	private updateDirty(): void {
		if (this.wasDirty === this.isDirty) return;
		this.wasDirty = this.isDirty;
		this.dirty.fire();
	}

	private setExternal(value: boolean): void {
		if (this.changed === value) return;
		this.changed = value;
		this.external.fire();
	}

	private reset(input: WordInput, revision: string): void {
		this.input = input;
		this.generation = generateUuid();
		this.revision = revision;
		this.setExternal(false);
		this.model.reset(input.source);
		this.baseline = this.model.getAlternativeVersionId();
		this.updateDirty();
	}

	/** A slow read must never replace input typed while the changed package was being parsed. */
	private async checkDisk(): Promise<void> {
		if (!this.revision) return;
		const id = ++this.checkId;
		try {
			await this.pendingSave?.catch(() => undefined);
			const data = await this.files.readFileBytes(this.resource, { size: limit });
			if (this.isDisposed || id !== this.checkId) return;
			if (data.revision === this.revision) return this.setExternal(false);
			if (this.isDirty) return this.setExternal(true);
			const model = await decodeDocsDocument(data.bytes, this.managed, this.owner, this.lifetime.signal);
			if (this.isDisposed || id !== this.checkId) return;
			if (this.isDirty) return this.setExternal(true);
			this.reset(model, data.revision);
		} catch {
			if (!this.isDisposed && id === this.checkId) this.setExternal(true);
		}
	}

	async editFromChat(version: string, edits: readonly ArtifactDocumentEdit[], signal: AbortSignal): Promise<string> {
		signal.throwIfAborted();
		if (this.isDisposed || this.changed || this.isReadonly || version !== this.editVersion) throw fileChanged();
		const source = this.model.getValue();
		const ranges = documentEditRanges(source, edits);
		if (this.input.original) {
			// Reject unsupported anchors before a chat batch enters the shared undo history.
			const document = await DocsDocument.open(await this.serialize(signal), this.owner, signal);
			signal.throwIfAborted();
			if (this.isDisposed || this.changed || version !== this.editVersion) throw fileChanged();
			document.apply(edits);
		}
		this.model.applyOperations(ranges.map(({ start, end, text }) => ({
			range: this.model.getRangeAt(start, end - start),
			text: start === end && source && text && !source.endsWith('\n') && !text.startsWith('\n') ? '\n' + text : text,
		})));
		const result = this.model.getValue();
		await this.save(signal);
		return result;
	}

	backup(): string {
		return JSON.stringify({ revision: this.revision, source: this.model.getValue() });
	}

	restoreBackup(content: string): void {
		const backup: unknown = JSON.parse(content);
		if (!isRecord(backup) || typeof backup.revision !== 'string' || typeof backup.source !== 'string' || backup.source.length > limit
			|| this.isDisposed || this.isDirty || this.isReadonly) throw fileChanged();
		this.setExternal(backup.revision !== this.revision);
		this.model.reset(backup.source);
		this.baseline = -1;
		this.updateDirty();
	}

	/** Apply text changes to a disposable package, never to a second editable model. */
	async serialize(signal: AbortSignal, workingFile = false): Promise<Uint8Array> {
		const source = this.model.getValue();
		const { original, source: initial } = this.input;
		if (!original) return exportDocsDocument(source, 'docx', this.owner, signal, workingFile);
		if (source === initial) return original;
		const document = await DocsDocument.open(original, this.owner, signal);
		const before = document.paragraphs;
		const after = source.split('\n');
		// A line break inside a paragraph must not overwrite the following Word paragraph.
		if (after.length > before.length && !source.startsWith(initial + '\n')) {
			const change = changedText(initial, source);
			const prefix = initial.slice(0, change.start);
			const index = prefix.split('\n').length - 1;
			const start = prefix.length - 1 - prefix.lastIndexOf('\n');
			if (index < before.length && change.end - change.start + start <= before[index].text.length) {
				document.replace(index, start, start + change.end - change.start, change.text);
				return document.serialize();
			}
		}
		if (after.length < before.length) throw new Error(localize({ bundle: 'ash.docs', key: 'docxProtected' }, 'Choose plain text within one editable paragraph. Fields, drawings and revisions are preserved.'));
		for (let index = 0; index < before.length; index++) {
			if (before[index].text === after[index]) continue;
			const { start, end, text } = changedText(before[index].text, after[index]);
			document.replace(index, start, end, text);
		}
		if (after.length > before.length) document.apply([{ type: 'append', text: after.slice(before.length).join('\n') }]);
		return document.serialize();
	}

	async save(signal: AbortSignal): Promise<void> {
		while (this.pendingSave) await this.pendingSave;
		signal.throwIfAborted();
		if (!this.isDirty) return;
		if (this.isDisposed || this.changed || this.isReadonly) throw fileChanged();
		const version = this.model.getAlternativeVersionId();
		const revision = this.revision;
		const write = this.serialize(signal, true).then(async bytes => {
			if (!revision) await this.files.createDirectory(dirname(this.resource));
			signal.throwIfAborted();
			if (this.isDisposed || this.changed || revision !== this.revision) throw fileChanged();
			if (bytes.length > limit) throw new RangeError(localize('document.output.tooLarge', 'Document output exceeds 64 MiB.'));
			return this.files.writeFileBytes(this.resource, bytes, !revision ? { create: true, overwrite: false } : {
				create: false, overwrite: true, expectedRevision: revision,
			}, signal);
		}).then(result => {
			if (this.isDisposed) return;
			this.checkId++;
			this.revision = result.revision;
			if (this.draftStorage) {
				resolveUntitledArtifact(this.draftStorage, this.resource, true);
				this.draftStorage = undefined;
			}
			this.baseline = version;
			this.setExternal(false);
			this.updateDirty();
		});
		this.pendingSave = write;
		try { await write; }
		catch (error) { void this.checkDisk(); throw error; }
		finally { this.pendingSave = undefined; }
	}

	async saveAs(resource: URI, signal: AbortSignal): Promise<void> {
		if (!isLocalDocx(resource) || extUri.isEqual(this.resource, resource)) {
			throw new Error(localize({ bundle: 'ash.docs', key: 'docxCopy' }, 'Choose a new .docx file for the copy.'));
		}
		await this.files.writeFileBytes(resource, await this.serialize(signal), { create: true, overwrite: false }, signal);
	}

	async revert(signal: AbortSignal): Promise<void> {
		await this.pendingSave;
		if (!this.revision) return this.reset({ source: '', protectedDocument: false }, '');
		const version = this.editVersion;
		const data = await this.files.readFileBytes(this.resource, { size: limit });
		const model = await decodeDocsDocument(data.bytes, this.managed, this.owner, signal);
		signal.throwIfAborted();
		if (this.isDisposed || version !== this.editVersion) throw fileChanged();
		this.checkId++;
		this.reset(model, data.revision);
	}

	override dispose(): void {
		this.lifetime.abort();
		super.dispose();
	}
}
