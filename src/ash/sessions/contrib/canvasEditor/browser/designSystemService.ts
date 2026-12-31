import { artifactDigest } from '../../artifact/common/artifactStorage.js';
import { unzipFiles } from '../../../../base/browser/zip.js';
import { TaskQueue } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { isValidBasename } from '../../../../base/common/extpath.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { basename, dirname } from '../../../../base/common/resources.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { createZip } from '../../../../base/common/zip.js';
import { localize } from '../../../../nls.js';
import { FileKind, FileNotFoundError, IFileService } from '../../../../platform/files/common/files.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { isArtifactName } from '../../artifact/common/artifactWorkspace.js';
import { parseCanvasDesignTokens } from '../../canvas/common/model/canvasDesignTokens.js';
import { snapshotCanvasValue } from '../../canvas/common/model/canvasDocument.js';
import { maxDesignGuidanceLength, type CanvasLibrary } from '../../canvas/common/model/canvasResources.js';

const catalogKey = 'sessions.designSystems.catalogRevision';
const catalogByteLimit = 32 * 1024 * 1024;
export const tokenFileLimit = 1_048_576;
export const designSystemScheme = 'ash-design-system';

export interface DesignSystemSource {
	readonly name: string;
	readonly tokens: unknown;
	readonly guidance?: string;
}

export interface DesignSystem {
	readonly library: CanvasLibrary;
	readonly source: DesignSystemSource;
}

export interface DesignSystemCatalog {
	readonly systems: readonly DesignSystem[];
	readonly defaultId?: string;
}

export const IDesignSystemService = createServiceIdentifier<IDesignSystemService>('designSystemService');
export interface IDesignSystemService {
	readonly _serviceBrand: undefined;
	readonly catalog: IObservable<DesignSystemCatalog | undefined>;
	load(refresh?: boolean): Promise<DesignSystemCatalog>;
	save(source: DesignSystemSource, replacing?: CanvasLibrary, signal?: AbortSignal): Promise<DesignSystem>;
	remove(library: CanvasLibrary): Promise<void>;
	setDefault(library: CanvasLibrary | undefined): Promise<void>;
}

function invalidSystem(): Error {
	return new TypeError(localize('sessions.design.invalidSystem', 'Check the design system name, tokens and usage notes.'));
}

export function systemSourceName(resource: URI): string {
	const filename = basename(resource).replace(/\.json$/iu, '');
	return (filename.toLowerCase() === 'tokens' ? basename(dirname(resource)) : filename) || filename;
}

function sourceText(bytes: Uint8Array, limit: number): string {
	if (bytes.byteLength > limit * 4) throw invalidSystem();
	const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	if (text.length > limit) throw invalidSystem();
	return text;
}

export function designSystemManifest(tokens: unknown): string {
	const compact = JSON.stringify(tokens);
	if (compact.length > 64 * 1024) return compact;
	const pretty = JSON.stringify(tokens, null, 2);
	return pretty.length <= tokenFileLimit ? pretty : compact;
}

/** Export only user-reviewed source files. Catalog IDs, grants and document snapshots stay local. */
export function designSystemArchive({ name, tokens, guidance }: DesignSystemSource) {
	const folder = isValidBasename(name, true) && new TextEncoder().encode(name).length <= 240 ? name : 'design-system';
	const files = [{ path: folder + '/tokens.json', contents: VSBuffer.fromString(designSystemManifest(tokens)) }];
	if (guidance) files.push({ path: folder + '/README.md', contents: VSBuffer.fromString(guidance) });
	return { filename: folder + '.zip', bytes: createZip(files).buffer };
}

export async function readDesignSystemSource(files: IFileService, resource: URI, signal = new AbortController().signal): Promise<DesignSystemSource> {
	signal.throwIfAborted();
	const kind = (await files.stat(resource)).kind;
	if (kind !== FileKind.Directory && kind !== FileKind.File) throw invalidSystem();
	const folder = kind === FileKind.Directory;
	if (!folder && /\.zip$/iu.test(resource.path)) {
		const { bytes } = await files.readFileBytes(resource, { size: (tokenFileLimit + maxDesignGuidanceLength) * 4 + 4096 });
		const entries = await unzipFiles(bytes, signal);
		const paths = [...entries.keys()].filter(path => /^(?:[^/]+\/)?tokens\.json$/u.test(path));
		if (paths.length !== 1) throw invalidSystem();
		const prefix = paths[0].slice(0, -'tokens.json'.length);
		const name = prefix ? prefix.slice(0, -1) : basename(resource).slice(0, -4);
		const tokens: unknown = JSON.parse(sourceText(entries.get(paths[0])!, tokenFileLimit));
		const notes = entries.get(prefix + 'README.md');
		const guidance = notes && sourceText(notes, maxDesignGuidanceLength).trim();
		return { name, tokens, ...(guidance && { guidance }) };
	}
	const manifest = folder ? resource.joinPathSegment('tokens.json') : resource;
	const read = async (file: URI, limit: number) => {
		signal.throwIfAborted();
		if (folder && (await files.stat(file)).kind !== FileKind.File) throw invalidSystem();
		const { bytes } = await files.readFileBytes(file, { size: limit * 4 });
		return sourceText(bytes, limit);
	};
	const tokens: unknown = JSON.parse(await read(manifest, tokenFileLimit));
	let guidance: string | undefined;
	if (folder) {
		try { guidance = (await read(resource.joinPathSegment('README.md'), maxDesignGuidanceLength)).trim(); }
		catch (error) { if (!(error instanceof FileNotFoundError)) throw error; }
	}
	return { name: systemSourceName(manifest), tokens, ...(guidance && { guidance }) };
}

/** Profile paths stay private. Only the opaque identity and the accepted values travel with the canvas. */
export async function compileDesignSystem(source: DesignSystemSource, id = generateUuid()): Promise<DesignSystem> {
	if (!isUUID(id) || !isArtifactName(source.name) || !isRecord(source.tokens)
		|| source.guidance !== undefined && (typeof source.guidance !== 'string' || source.guidance.length > maxDesignGuidanceLength)) throw invalidSystem();
	// Detach the manifest before hashing. Neither the importer nor an editor can mutate a published revision.
	const serialized = JSON.stringify(source.tokens);
	if (serialized.length > tokenFileLimit) throw invalidSystem();
	const tokens: unknown = JSON.parse(serialized);
	const { name, guidance } = source;
	const canonical = { name, tokens, ...(guidance && { guidance }) };
	const uri = URI.from({ scheme: designSystemScheme, path: '/' + id }).toString();
	const document = parseCanvasDesignTokens(tokens, uri, name, id);
	const version = await artifactDigest(JSON.stringify(canonical));
	return snapshotCanvasValue({ source: canonical, library: { id, name, uri, version, enabled: true, document, ...(guidance && { guidance }) } });
}

function changed(): Error {
	return new Error(localize('sessions.design.systemChanged', 'This design system changed or was removed. Refresh and try again.'));
}

/** The item reviewed in a picker can be replaced in a different window while it is open. */
export function checkDesignSystemVersion(catalog: DesignSystemCatalog, expected: CanvasLibrary): void {
	if (!catalog.systems.some(({ library }) => library.id === expected.id && library.version === expected.version)) throw changed();
}

/** The catalog and personal default are one revision-checked profile file. Serialize local changes
 * and reread before each mutation so another window's edits cannot be silently overwritten. */
export class DesignSystemService extends Disposable implements IDesignSystemService {
	declare readonly _serviceBrand: undefined;
	readonly catalog = observableValue<DesignSystemCatalog | undefined>(this, undefined);
	private readonly queue = new TaskQueue();
	private readonly file: URI;
	private revision?: string;

	constructor(
		@IFileService private readonly files: IFileService,
		@IStorageService private readonly storage: IStorageService,
		@IUserDataProfileService profiles: IUserDataProfileService,
	) {
		super();
		this.file = profiles.currentProfile.location.joinPathSegment('design-systems.json');
		this._register(storage.onDidChangeValue(event => {
			if (event.external && event.scope === StorageScope.PROFILE && event.key === catalogKey && this.catalog.get()) {
				void this.load(true).catch(() => this.catalog.set(undefined));
			}
		}));
	}

	load(refresh = false): Promise<DesignSystemCatalog> {
		return this.queue.schedule(() => !refresh && this.catalog.get() || this.read());
	}

	async save(source: DesignSystemSource, replacing?: CanvasLibrary, signal?: AbortSignal): Promise<DesignSystem> {
		signal?.throwIfAborted();
		const added = await compileDesignSystem(source, replacing?.id);
		await this.change(replacing, current => ({
			...current, systems: [...current.systems.filter(system => system.library.id !== added.library.id), added],
		}), signal);
		return added;
	}

	remove(library: CanvasLibrary): Promise<void> {
		return this.change(library, current => ({
			systems: current.systems.filter(system => system.library.id !== library.id),
			defaultId: current.defaultId === library.id ? undefined : current.defaultId,
		}));
	}

	setDefault(library: CanvasLibrary | undefined): Promise<void> {
		return this.change(library, current => ({ ...current, defaultId: library?.id }));
	}

	private async read(): Promise<DesignSystemCatalog> {
		let stored;
		try { stored = await this.files.readFileBytes(this.file, { size: catalogByteLimit }); }
		catch (error) { if (!(error instanceof FileNotFoundError)) throw error; }
		const existing = this.catalog.get();
		if (existing && this.revision === stored?.revision) return existing;
		const data: unknown = stored ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(stored.bytes)) : { version: 1, systems: [] };
		if (!isRecord(data) || data.version !== 1 || !Array.isArray(data.systems)) throw invalidSystem();
		const ids = new Set<string>();
		const systems: DesignSystem[] = [];
		for (const item of data.systems) {
			if (!isRecord(item) || typeof item.id !== 'string' || ids.has(item.id) || typeof item.name !== 'string'
				|| item.guidance !== undefined && typeof item.guidance !== 'string') throw invalidSystem();
			ids.add(item.id);
			systems.push(await compileDesignSystem({ name: item.name, tokens: item.tokens, guidance: item.guidance }, item.id));
		}
		if (data.defaultId !== undefined && (typeof data.defaultId !== 'string' || !ids.has(data.defaultId))) throw invalidSystem();
		return this.publish({ systems, defaultId: data.defaultId }, stored?.revision);
	}

	private change(expected: CanvasLibrary | undefined, update: (catalog: DesignSystemCatalog) => DesignSystemCatalog, signal?: AbortSignal): Promise<void> {
		return this.queue.schedule(async () => {
			signal?.throwIfAborted();
			const current = await this.read();
			if (expected) checkDesignSystemVersion(current, expected);
			const next = update(current);
			const content = JSON.stringify({ version: 1, defaultId: next.defaultId, systems: next.systems.map(({ library, source }) => ({ id: library.id, ...source })) });
			if (new TextEncoder().encode(content).length > catalogByteLimit) throw new Error(localize('sessions.design.catalogFull', 'The design system library exceeds 32 MB. Remove an unused system and try again.'));
			if (!this.revision) await this.files.createDirectory(dirname(this.file));
			signal?.throwIfAborted();
			if (this.isDisposed) throw changed();
			const result = await this.files.writeFile({ resource: this.file, content, expectedRevision: this.revision },
				{ create: this.revision === undefined, overwrite: this.revision !== undefined }, signal);
			this.publish(next, result.revision);
			this.storage.store(catalogKey, result.revision, StorageScope.PROFILE, StorageTarget.MACHINE);
		});
	}

	private publish(catalog: DesignSystemCatalog, revision?: string): DesignSystemCatalog {
		this.revision = revision;
		const first = catalog.defaultId;
		const systems = [...catalog.systems].sort((a, b) => Number(b.library.id === first) - Number(a.library.id === first)
			|| a.library.name.localeCompare(b.library.name) || a.library.id.localeCompare(b.library.id));
		const next = Object.freeze({ ...catalog, systems: Object.freeze(systems) });
		if (!this.isDisposed) this.catalog.set(next);
		return next;
	}
}
