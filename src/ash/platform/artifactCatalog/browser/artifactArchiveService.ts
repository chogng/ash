import type { ZipSource } from '../../../base/browser/zip.js';
import { decodeBase64Strict, encodeBase64, VSBuffer } from '../../../base/common/buffer.js';
import { byteChunkSize, byteSource, chunkBytes, collectBytes, exactBytes, type IByteSource } from '../../../base/common/byteStream.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';
import type { AppServerProtocolClient } from '../../agentHost/common/appServerProtocolClient.js';
import { APP_SERVER_METHODS, type ArtifactArchiveParams, type ArtifactArchiveResult } from '../../../../../.build/protocol/typescript/index.js';

export interface IArchiveEntry extends IByteSource {
	buffer(): Promise<Uint8Array>;
}

type File = { path: string; contents: IByteSource | Uint8Array; };
type Archive = IByteSource & AsyncDisposable;
type Directory = { entries: Map<string, IArchiveEntry>; } & AsyncDisposable;

export const IArtifactArchiveService = createServiceIdentifier<IArtifactArchiveService>('artifactArchiveService');

export interface IArtifactArchiveService {
	readonly _serviceBrand: undefined;
	pack(files: readonly File[], signal: AbortSignal): Promise<Archive | undefined>;
	unpack(source: ZipSource, signal: AbortSignal): Promise<Directory | undefined>;
}

const maxBytes = 1024 ** 3;
const maxFiles = 16_384;
const uploadChunk = 192 * 1024;

async function* payload(files: readonly File[]) {
	for (const { contents } of files) {
		const source = ArrayBuffer.isView(contents) ? byteSource(contents) : contents;
		yield* exactBytes(source.stream(), source.size);
	}
}

async function* fileBytes(source: ZipSource, signal: AbortSignal) {
	if (ArrayBuffer.isView(source)) {
		yield* byteSource(source).stream();
		return;
	}
	for (let offset = 0; offset < source.size; offset += uploadChunk) {
		signal.throwIfAborted();
		const length = Math.min(uploadChunk, source.size - offset);
		const bytes = 'slice' in source
			? new Uint8Array(await source.slice(offset, offset + length).arrayBuffer())
			: await source.read(offset, length, signal);
		if (bytes.length !== length) throw new Error('Truncated archive input');
		yield bytes;
	}
}

/** Raw bytes and entry names only. A partial transfer never falls through to
 * another writer, and resource handles cannot cross an App Server restart. */
export class AppServerArtifactArchives implements IArtifactArchiveService {
	readonly _serviceBrand: undefined;
	constructor(private readonly client: AppServerProtocolClient) { }

	async pack(files: readonly File[], signal: AbortSignal): Promise<Archive | undefined> {
		if (this.client.capabilities?.contracts.artifactArchive?.version !== 1 || files.length > maxFiles) return undefined;
		const parts = files.map(({ path, contents }) => ({ path, size: ArrayBuffer.isView(contents) ? contents.byteLength : contents.size }));
		const size = parts.reduce((sum, part) => sum + part.size, 0);
		if (size > maxBytes) return undefined;
		const result = await this.transfer({ type: 'pack', jobId: generateUuid(), parts, size }, payload(files), signal);
		return { ...result.slice(0, result.size), [Symbol.asyncDispose]: result.close };
	}

	async unpack(source: ZipSource, signal: AbortSignal): Promise<Directory | undefined> {
		const size = ArrayBuffer.isView(source) ? source.byteLength : source.size;
		if (this.client.capabilities?.contracts.artifactArchive?.version !== 1 || size > maxBytes) return undefined;
		const result = await this.transfer({ type: 'unpack', jobId: generateUuid(), size }, fileBytes(source, signal), signal);
		const entries = new Map<string, IArchiveEntry>();
		let offset = 0;
		try {
			for (const part of result.parts) {
				if (entries.has(part.path) || part.size > result.size - offset) throw new Error('Invalid archive directory');
				const source = result.slice(offset, part.size);
				let cached: Promise<Uint8Array> | undefined;
				entries.set(part.path, { ...source, buffer: () => cached ??= collectBytes(source) });
				offset += part.size;
			}
			if (offset !== result.size) throw new Error('Truncated archive directory');
			return { entries, [Symbol.asyncDispose]: result.close };
		} catch (error) {
			await result.close();
			throw error;
		}
	}

	private async transfer(start: Extract<ArtifactArchiveParams, { type: 'pack' | 'unpack'; }>, input: AsyncIterable<Uint8Array>, signal: AbortSignal) {
		const { jobId, size } = start;
		const client = this.client;
		const generation = client.generation;
		const current = () => generation === client.generation && client.isReady;
		const check = () => {
			signal.throwIfAborted();
			if (!current()) throw new Error('The archive connection changed');
		};
		const call = (params: ArtifactArchiveParams) => {
			check();
			return client.request(APP_SERVER_METHODS['artifactCatalog/archive'], params, { signal });
		};
		let output: Extract<ArtifactArchiveResult, { type: 'output'; }>;
		try {
			const opened = await call(start);
			if (opened.type !== 'input' || opened.offset !== 0) throw new Error('Invalid archive handle');
			let offset = 0;
			for await (const bytes of chunkBytes(exactBytes(input, size), uploadChunk)) {
				const appended = await call({ type: 'append', jobId, offset, dataBase64: encodeBase64(VSBuffer.wrap(bytes)) });
				offset += bytes.byteLength;
				if (appended.type !== 'input' || appended.offset !== offset) throw new Error('Invalid archive offset');
			}
			const done = await call({ type: 'finish', jobId });
			if (done.type !== 'output') throw new Error('Missing archive output');
			output = done;
		} catch (error) {
			if (current()) await client.request(APP_SERVER_METHODS['artifactCatalog/archive'], { type: 'release', jobId }).catch(() => { });
			throw error;
		}

		const { resource: { resourceId, size: total }, parts } = output;
		let closed = false;
		const close = async () => {
			if (closed) return;
			closed = true;
			if (current()) await client.request(APP_SERVER_METHODS['resource/release'], { resourceId }).catch(() => { });
		};
		const slice = (start: number, size: number): IByteSource => ({
			size,
			async *stream() {
				for (let offset = start; offset < start + size;) {
					check();
					if (closed) throw new Error('The archive has been released');
					const maxBytes = Math.min(byteChunkSize, start + size - offset);
					const result = await client.request(APP_SERVER_METHODS['resource/read'], { resourceId, offset, maxBytes }, { signal });
					const bytes = decodeBase64Strict(result.dataBase64).buffer;
					if (result.resourceId !== resourceId || result.offset !== offset || result.decodedLength !== bytes.length
						|| !bytes.length || bytes.length > maxBytes || result.eof !== (offset + bytes.length === total)) {
						throw new Error('Invalid archive response');
					}
					offset += bytes.length;
					yield bytes;
				}
			},
		});
		return { slice, size: total, parts, close };
	}
}
