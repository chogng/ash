import { decodeBase64, encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { extUri } from '../../../../base/common/resources.js';
import { isRecord } from '../../../../base/common/types.js';
import type { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IFileService } from '../../../../platform/files/common/files.js';
import type { IWorkingCopy } from '../../../../workbench/services/workingCopy/common/workingCopy.js';
import type { ArtifactDocumentEdit } from '../../../services/appTools/common/artifactTools.js';
import { DOCX_CONTENT_TYPE, DOCX_EDITOR_ID, isLocalDocx } from '../common/docs.js';
import { DocxDocument } from './docxDocument.js';

const limit = 64 * 1024 * 1024;

function fileChanged(): Error {
	return new Error(localize({ bundle: 'ash.docs', key: 'docxChanged' }, 'The file changed outside Ash. Reload it or save a separate copy.'));
}

/** A connection lasts only while a Workbench pane holds this exact working copy. */
export class DocxWorkingCopy extends Disposable implements IWorkingCopy {
	readonly typeId = DOCX_EDITOR_ID;
	readonly backupKind = 'structuredDocument';
	readonly backupContentType = DOCX_CONTENT_TYPE;
	private readonly dirty = this._register(new Emitter<void>());
	private readonly external = this._register(new Emitter<void>());
	private readonly content = this._register(new Emitter<void>());
	readonly onDidChangeDirty = this.dirty.event;
	readonly onDidChangeExternalChange = this.external.event;
	readonly onDidChangeContent = this.content.event;

	private baseline = 0;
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
		private current: DocxDocument,
		private readonly fileReadonly: boolean,
	) {
		super();
		this._register(files.watch(resource));
		this._register(files.onDidChangeFiles(event => {
			if (event.contains(resource)) void this.checkDisk();
		}));
	}

	static async open(resource: URI, files: IFileService, owner: Document, signal: AbortSignal): Promise<DocxWorkingCopy> {
		if (!isLocalDocx(resource)) throw new TypeError(localize('document.output.unsupportedInput', 'The selected file format is not supported by this document provider.'));
		const [stat, data] = await Promise.all([files.stat(resource), files.readFileBytes(resource, { size: limit })]);
		signal.throwIfAborted();
		const document = await DocxDocument.open(data.bytes, owner, signal);
		signal.throwIfAborted();
		return new DocxWorkingCopy(resource, files, owner, data.revision, document, stat.readonly);
	}

	get document(): DocxDocument { return this.current; }
	get isDirty(): boolean { return this.current.version !== this.baseline; }
	get hasExternalChange(): boolean { return this.changed; }
	get readonly(): boolean { return this.fileReadonly || this.current.protectedDocument; }
	get editVersion(): string { return this.generation + '/' + this.current.version; }

	private setExternal(value: boolean): void {
		if (this.changed === value) return;
		this.changed = value;
		this.external.fire();
	}

	private reset(model: DocxDocument, revision: string, recovered = false): void {
		const wasDirty = this.isDirty;
		this.current = model;
		this.generation = generateUuid();
		this.baseline = recovered ? -1 : model.version;
		this.revision = revision;
		this.setExternal(false);
		if (wasDirty !== this.isDirty) this.dirty.fire();
		this.content.fire();
	}

	/** A slow read must never replace input typed while the changed package was being parsed. */
	private async checkDisk(): Promise<void> {
		const id = ++this.checkId;
		try {
			await this.pendingSave?.catch(() => undefined);
			const data = await this.files.readFileBytes(this.resource, { size: limit });
			if (this.isDisposed || id !== this.checkId) return;
			if (data.revision === this.revision) return this.setExternal(false);
			if (this.isDirty) return this.setExternal(true);
			const model = await DocxDocument.open(data.bytes, this.owner, this.lifetime.signal);
			if (this.isDisposed || id !== this.checkId) return;
			if (this.isDirty) return this.setExternal(true);
			this.reset(model, data.revision);
		} catch {
			if (!this.isDisposed && id === this.checkId) this.setExternal(true);
		}
	}

	update(change: (document: DocxDocument) => void): void {
		if (this.isDisposed || this.readonly) throw new Error(localize({ bundle: 'ash.docs', key: 'docxReadonly' }, 'This Word document is read-only.'));
		const previous = this.current.version;
		const wasDirty = this.isDirty;
		change(this.current);
		if (this.current.version === previous) return;
		if (wasDirty !== this.isDirty) this.dirty.fire();
		this.content.fire();
	}

	async editFromChat(version: string, edits: readonly ArtifactDocumentEdit[], signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		if (this.changed || version !== this.editVersion) throw fileChanged();
		this.update(document => document.apply(edits));
		await this.save(signal);
	}

	backup(): string {
		return JSON.stringify({ revision: this.revision, data: encodeBase64(VSBuffer.wrap(new Uint8Array(this.current.serialize()))) });
	}

	async restoreBackup(content: string): Promise<void> {
		const backup: unknown = JSON.parse(content);
		if (!isRecord(backup) || typeof backup.revision !== 'string' || typeof backup.data !== 'string' || backup.data.length > 4 * Math.ceil(limit / 3)) throw fileChanged();
		const version = this.editVersion;
		const model = await DocxDocument.open(decodeBase64(backup.data).buffer, this.owner, this.lifetime.signal);
		if (this.isDisposed || version !== this.editVersion || this.isDirty) throw fileChanged();
		const conflict = backup.revision !== this.revision;
		this.reset(model, backup.revision, true);
		this.setExternal(conflict);
	}

	async save(signal: AbortSignal): Promise<void> {
		while (this.pendingSave) await this.pendingSave;
		signal.throwIfAborted();
		if (!this.isDirty) return;
		if (this.isDisposed || this.changed || this.readonly) throw fileChanged();
		const version = this.current.version;
		const bytes = this.current.serialize();
		const write = this.files.writeFileBytes(this.resource, bytes, {
			create: false, overwrite: true, expectedRevision: this.revision,
		}, signal).then(result => {
			if (this.isDisposed) return;
			this.checkId++;
			const wasDirty = this.isDirty;
			this.revision = result.revision;
			this.baseline = version;
			this.setExternal(false);
			if (wasDirty !== this.isDirty) this.dirty.fire();
		});
		this.pendingSave = write;
		try { await write; }
		catch (error) { void this.checkDisk(); throw error; }
		finally { this.pendingSave = undefined; }
	}

	async saveAs(resource: URI, signal: AbortSignal): Promise<void> {
		if (resource.scheme !== Schemas.file || !isLocalDocx(resource) || extUri.isEqual(this.resource, resource)) {
			throw new Error(localize({ bundle: 'ash.docs', key: 'docxCopy' }, 'Choose a new .docx file for the copy.'));
		}
		await this.files.writeFileBytes(resource, this.current.serialize(), { create: true, overwrite: false }, signal);
	}

	async revert(signal: AbortSignal): Promise<void> {
		await this.pendingSave;
		const version = this.editVersion;
		const data = await this.files.readFileBytes(this.resource, { size: limit });
		const model = await DocxDocument.open(data.bytes, this.owner, signal);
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
