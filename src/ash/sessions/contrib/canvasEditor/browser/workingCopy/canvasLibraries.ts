import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { assetFiles } from '../../../canvas/browser/storage/canvasSource.js';
import { decodeCanvasMedia } from '../../../canvas/browser/storage/canvasPackageFiles.js';
import { artifactDigest } from '../../../artifact/common/artifactStorage.js';
import { localize } from '../../../../../nls.js';
import { basename } from '../../../../../base/common/resources.js';
import { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { FileNotFoundError, IFileService } from '../../../../../platform/files/common/files.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../../canvas/common/model/canvasDocument.js';
import { ResourceCommands } from '../../../canvas/common/commands/resourceCommands.js';
import type { CanvasImageSource } from '../../../canvas/browser/rendering/canvasMedia.js';
import { encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { isRecord } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { flattenCanvasShapes } from '../../../canvas/common/model/canvasShapes.js';
import { designSystemScheme, parseCanvasDesignTokens, systemSourceName, tokenFileLimit } from '../../../designSystem/common/designTokens.js';
import { IDesignSystemService } from '../../../designSystem/common/designSystem.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { emptyCanvasResources, getCanvasResourceCatalog, getCanvasLibraryShapes, type CanvasLibrary } from '../../../canvas/common/model/canvasResources.js';

const libraryFailed = localize('sessions.design.libraryFailed', 'Could not update the design library.');

export class CanvasLibraries {
	private updateRevision = 0;
	public get revision(): number { return this.updateRevision; }
	private readonly commands: ResourceCommands;

	constructor(
		private readonly copy: CanvasWorkingCopy,
		@IFileService private readonly files: IFileService,
		@IFileDialogService private readonly fileDialogs: IFileDialogService,
		@IDialogService private readonly dialogs: IDialogService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IInstantiationService private readonly services: IInstantiationService,
	) {
		this.commands = new ResourceCommands(copy.model);
	}

	private publication: { readonly documentId: string; readonly resource: URI; } | undefined;
	private readonly libraryUpdates = new Map<string, { readonly library: CanvasLibrary; readonly baseVersion: string; readonly media: ReadonlyMap<string, Uint8Array>; }>();

	public clear(): void {
		this.libraryUpdates.clear();
		this.updateRevision++;
	}

	public getUpdate(current: CanvasLibrary): CanvasLibrary | undefined {
		const pending = this.libraryUpdates.get(current.id);
		return pending?.baseVersion === current.version ? pending.library : undefined;
	}

	private review(current: CanvasLibrary, loaded: { library: CanvasLibrary; media: ReadonlyMap<string, Uint8Array>; }): boolean {
		this.updateRevision++;
		if (current.version === loaded.library.version) {
			this.libraryUpdates.delete(current.id);
			return false;
		}
		this.libraryUpdates.set(current.id, { ...loaded, baseVersion: current.version });
		return true;
	}

	private readonly images = new WeakCachedFunction((library: CanvasLibrary) => {
		const pending = this.libraryUpdates.get(library.id);
		return this.copy.getEmbeddedImageSources(library.document, pending?.library === library ? pending.media : undefined);
	});

	public getImageSources(library: CanvasLibrary): ReadonlyMap<string, CanvasImageSource> {
		return this.images.get(library);
	}

	public async publish(): Promise<void> {
		await this.copy.runFileEdit(libraryFailed, async () => {
			const source = this.copy.model.value;
			const resource = this.publication?.documentId === source.documentId ? this.publication.resource : await this.fileDialogs.showSaveDialog({ title: localize('sessions.design.publishLibrary', 'Publish library'), defaultUri: this.workspace.getWorkspace().folders[0]?.uri.joinPathSegment('library.ash-design-library'), filters: [{ name: localize('sessions.design.designLibrary', 'Design library'), extensions: ['ash-design-library'] }] });
			if (!resource || this.copy.isDisposed) { return; }
			const resources = source.resources ?? emptyCanvasResources;
			const reusable = (shapes: readonly CanvasShape[]): readonly CanvasShape[] => shapes.flatMap(shape => shape.kind === 'frame' && shape.component ? [shape] : shape.kind === 'frame' || shape.kind === 'group' ? reusable(shape.children) : []);
			const shapes = reusable([...source.shapes, ...getCanvasLibraryShapes(resources)]);
			const images = new Set(flattenCanvasShapes(shapes).filter(shape => shape.kind === 'image').map(shape => shape.assetId + '/' + shape.assetVersionId));
			const assets = source.assets.flatMap(asset => { const versions = asset.versions.filter(version => images.has(asset.id + '/' + version.id)); return versions.length ? [{ ...asset, versions }] : []; });
			const document = documentFromShapes(shapes, { ...source, resources: { ...getCanvasResourceCatalog(resources), libraries: [], modes: resources.modes } }, assets);
			const media: Record<string, string> = {};
			await this.copy.loadVideoSources(document);
			for (const asset of document.assets) {
				for (const version of assetFiles(asset)) {
					const bytes = this.copy.readMedia(version);
					if (await artifactDigest(bytes) !== version.sha256) { throw new Error(localize('sessions.design.mediaCorrupt', 'Media content does not match its saved version: {0}', asset.name)); }
					media[version.sha256] = encodeBase64(VSBuffer.wrap(bytes));
				}
			}
			let expectedRevision: string | undefined;
			try {
				const current = await this.files.readFile(resource);
				const old: unknown = JSON.parse(current.content);
				if (!isRecord(old) || old.kind !== 'ash-design-library' || !isRecord(old.document) || old.document.documentId !== source.documentId) { throw new Error(localize('sessions.design.libraryConflict', 'This library contains conflicting resource identities.')); }
				expectedRevision = current.revision;
			} catch (error) { if (!(error instanceof FileNotFoundError)) { throw error; } }
			const name = basename(resource).replace(/\.ash-design-library$/u, '');
			await this.files.writeFile({ resource, expectedRevision, content: JSON.stringify({ kind: 'ash-design-library', name, document: JSON.parse(serializeCanvasDocument(document)), media }) });
			if (!this.copy.isDisposed) { this.publication = { documentId: source.documentId, resource }; this.copy.report(localize('sessions.design.libraryPublished', 'Published {0}. Other files can review and accept this version.', name)); }
		});
	}

	public async add(isCurrent: () => boolean = () => true): Promise<void> {
		await this.copy.runFileEdit(libraryFailed, async token => {
			if (this.copy.isDisposed || !isCurrent()) return;
			const paths = await this.fileDialogs.showOpenDialog({
				title: localize('sessions.design.addLibrary', 'Add library'), canSelectFiles: true, canSelectFolders: false,
				filters: [{ name: localize('sessions.design.designSystemFiles', 'Design libraries and tokens'), extensions: ['ash-design-library', 'json'] }],
			});
			if (!paths?.length || this.copy.isDisposed || !isCurrent() || token !== this.copy.model.version) return;
			const loaded = await this.readLibrary(paths[0]);
			if (this.copy.isDisposed || !isCurrent() || token !== this.copy.model.version) return;
			const current = this.commands.value.libraries.find(library => library.id === loaded.library.id);
			if (current) {
				if (this.review(current, loaded)) {
					this.copy.report(localize('sessions.design.libraryPending', 'Review the update to {0} in Design resources.', current.name));
				} else if (!current.enabled) {
					this.commands.setLibraryEnabled(current.id, true);
				}
			} else {
				this.applyLibrary(loaded.library, loaded.media);
				this.copy.report(localize('sessions.design.libraryAdded', 'Added {0} to Design resources.', loaded.library.name));
			}
		});
	}

	public async checkUpdate(id: string): Promise<void> {
		await this.copy.runFileEdit(libraryFailed, async token => {
			const current = this.commands.value.libraries.find(library => library.id === id);
			if (!current) return;
			const resource = URI.parse(current.uri);
			const loaded = resource.scheme === designSystemScheme
				? await this.readDesignSystem(current)
				: await this.readLibrary(resource);
			if (this.copy.isDisposed || token !== this.copy.model.version) { return; }
			if (loaded.library.id !== id) { throw new TypeError(localize('sessions.design.libraryConflict', 'This library contains conflicting resource identities.')); }
			if (!this.review(current, loaded)) { this.copy.report(localize('sessions.design.libraryCurrent', '{0} is up to date.', current.name)); }
		});
	}

	public acceptUpdate(id: string): void {
		const current = this.commands.value.libraries.find(item => item.id === id);
		const update = this.libraryUpdates.get(id);
		if (this.copy.isBusy || !current || !update || update.baseVersion !== current.version) return;
		const { library } = update;
		try {
			this.applyLibrary({ ...library, enabled: current.enabled }, update.media);
			this.libraryUpdates.delete(id);
			this.updateRevision++;
			this.copy.report(localize('sessions.design.libraryUpdated', 'Updated {0}. Instance overrides were retained.', library.name));
		} catch (error) { void this.dialogs.error(libraryFailed, String(error)); }
	}

	private applyLibrary(library: CanvasLibrary, media: ReadonlyMap<string, Uint8Array>): void {
		this.copy.applyWithMedia(media, () => this.commands.acceptLibrary(library));
	}

	private async readDesignSystem(current: CanvasLibrary) {
		const catalog = await this.services.get(IDesignSystemService).load(true);
		const system = catalog.systems.find(({ library }) => library.id === current.id && library.uri === current.uri);
		if (!system) throw new Error(localize('sessions.design.systemRemoved', 'This design system is no longer available. The document keeps its saved copy.'));
		return { library: system.library, media: new Map<string, Uint8Array>() };
	}

	private async readLibrary(resource: URI): Promise<{ readonly library: CanvasLibrary; readonly media: ReadonlyMap<string, Uint8Array>; }> {
		const read = await this.files.readFile(resource);
		const json = resource.path.toLowerCase().endsWith('.json');
		if (json && read.content.length > tokenFileLimit) {
			throw new TypeError(localize('sessions.design.tokensTooLarge', 'The design token file exceeds 1,048,576 characters.'));
		}
		const value: unknown = JSON.parse(read.content);
		if (json && isRecord(value) && value.kind === undefined) {
			const name = systemSourceName(resource);
			const uri = resource.toString();
			const document = parseCanvasDesignTokens(value, uri, name);
			const version = await artifactDigest(read.content);
			return { library: { id: document.documentId, name, uri, version, enabled: true, document }, media: new Map() };
		}
		if (!isRecord(value) || value.kind !== 'ash-design-library' || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 256 || !isRecord(value.media) || Object.keys(value).some(key => !['kind', 'name', 'document', 'media'].includes(key))) { throw new TypeError(localize('sessions.design.invalidResources', 'Invalid design resource, binding, or circular variable alias.')); }
		const document = parseCanvasDocument(JSON.stringify(value.document));
		if (document.resources?.libraries.length) { throw new TypeError(localize('sessions.design.libraryConflict', 'This library contains conflicting resource identities.')); }
		const media = new Map<string, Uint8Array>();
		for (const asset of document.assets) {
			for (const version of assetFiles(asset)) {
				const bytes = decodeCanvasMedia(value.media[version.sha256]);
				if (await artifactDigest(bytes) !== version.sha256) { throw new Error(localize('sessions.design.mediaCorrupt', 'Media content does not match its saved version: {0}', asset.name)); }
				media.set(version.sha256, bytes);
			}
		}
		return { library: { id: document.documentId, name: value.name, uri: resource.toString(), version: await artifactDigest(read.content), enabled: true, document }, media };
	}
}
