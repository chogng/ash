import type { IByteReader } from '../../../base/common/byteStream.js';
import type { Event } from '../../../base/common/event.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';
import type { URI } from '../../../base/common/uri.js';
import { extUri, type IExtUri } from '../../../base/common/resources.js';
import { throwIfCancelled, type CancellationToken } from '../../../base/common/cancellation.js';
import type { VSBufferReadableStream } from '../../../base/common/buffer.js';
import type { ReadableStreamEvents } from '../../../base/common/stream.js';
import { localize } from '../../../nls.js';
import type { IResourceApi } from '../../agentHost/common/appServerApi.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

/** Formats a raw byte count for file surfaces. */
export class ByteSize {
	static readonly KB = 1024;
	static readonly MB = ByteSize.KB ** 2;
	static readonly GB = ByteSize.KB ** 3;
	static readonly TB = ByteSize.KB ** 4;

	static formatSize(bytes: number): string {
		const size = Number.isFinite(bytes) ? bytes : 0;
		if (size < ByteSize.KB) return localize('sizeB', '{0}B', size.toFixed(0));
		if (size < ByteSize.MB) return localize('sizeKB', '{0}KB', (size / ByteSize.KB).toFixed(2));
		if (size < ByteSize.GB) return localize('sizeMB', '{0}MB', (size / ByteSize.MB).toFixed(2));
		if (size < ByteSize.TB) return localize('sizeGB', '{0}GB', (size / ByteSize.GB).toFixed(2));
		return localize('sizeTB', '{0}TB', (size / ByteSize.TB).toFixed(2));
	}
}

/** Stable file kind used by Workbench consumers independently of wire DTOs. */
export enum FileKind {
	Directory = 'directory',
	File = 'file',
	SymbolicLink = 'symbolicLink',
	Other = 'other',
}

/** Metadata for one existing workspace resource. */
export interface IFileStat {
	readonly resource: URI;
	readonly kind: FileKind;
	readonly sizeBytes: number;
	readonly readonly: boolean;
	readonly modifiedAtMillis: number | undefined;
}

/** Text read from a workspace resource together with its opaque exact-content revision. */
export interface IFileContent {
	readonly resource: URI;
	readonly content: string;
	readonly encoding?: string;
	readonly revision: string;
}

/** Exact stored bytes read from a resource together with their opaque content revision. */
export interface IFileBytes {
	readonly resource: URI;
	readonly bytes: Uint8Array;
	readonly revision: string;
}

/** One conditional text write requested by a Workbench persistence service. */
export interface IFileWriteRequest {
	readonly resource: URI;
	readonly content: string;
	readonly encoding?: string;
	/** Omit only when intentionally creating or overwriting without a prior read. */
	readonly expectedRevision?: string;
}

/** Result of a workspace write, including the new opaque content revision. */
export interface IFileWriteResult {
	readonly stat: IFileStat;
	readonly revision: string;
}

export type FileExistingTargetBehavior = 'error' | 'overwrite' | 'ignore';
export type FileMissingTargetBehavior = 'error' | 'ignore';
export type FileDeleteMode = 'fileOrEmptyDirectory' | 'recursive';

export enum FileSystemProviderCapabilities {
	None = 0,
	FileReadWrite = 1 << 1,
	FileOpenReadWriteClose = 1 << 2,
	FileFolderCopy = 1 << 3,
	FileReadStream = 1 << 4,
	FileWriteElevated = 1 << 5,
	FileWriteUnlock = 1 << 6,
	PathCaseSensitive = 1 << 10,
	Readonly = 1 << 11,
}

/** A staged writer publishes exactly this many bytes under the specified generation. */
export interface IFileStreamWriteOptions {
	readonly sizeBytes: number;
	readonly overwrite: boolean;
	readonly writeGeneration?: string;
}

/** Selects creation or replacement and optionally checks the stored content revision. */
export interface IFileWriteOptions {
	/** A mounted provider may require its active storage generation in addition to the file revision. */
	readonly writeGeneration?: string;
	/** Explicit user retry; providers must reject it unless they own system elevation. */
	readonly writeElevated?: boolean;
	/** Explicit retry that makes an existing file writable without system elevation. */
	readonly unlock?: boolean;
	readonly create: boolean;
	readonly overwrite: boolean;
	readonly expectedRevision?: string;
}

export interface IWatchOptions {
	readonly recursive: boolean;
	readonly excludes: readonly string[];
}

export enum FileSystemProviderErrorCode {
	FileExists = 'EntryExists',
	FileNotFound = 'EntryNotFound',
	FileNotADirectory = 'EntryNotADirectory',
	FileIsADirectory = 'EntryIsADirectory',
	FileExceedsStorageQuota = 'EntryExceedsStorageQuota',
	FileTooLarge = 'EntryTooLarge',
	FileWriteLocked = 'EntryWriteLocked',
	FileNotText = 'EntryNotText',
	NoPermissions = 'NoPermissions',
	Unavailable = 'Unavailable',
	Unknown = 'Unknown',
}

export interface IFileSystemProviderError extends Error {
	readonly code: FileSystemProviderErrorCode;
}

export class FileSystemProviderError extends Error implements IFileSystemProviderError {
	constructor(message: string, public readonly code: FileSystemProviderErrorCode) {
		super(message);
		this.name = `${code} (FileSystemError)`;
	}
}

export function createFileSystemProviderError(error: Error | string, code: FileSystemProviderErrorCode): FileSystemProviderError {
	return new FileSystemProviderError(typeof error === 'string' ? error : error.message, code);
}

/** Revives the stable category retained by channel error serialization. */
export function toFileSystemProviderErrorCode(error: Error | undefined | null): FileSystemProviderErrorCode {
	if (error instanceof FileSystemProviderError) { return error.code; }
	if (error?.name === 'FileNotFoundError') { return FileSystemProviderErrorCode.FileNotFound; }
	if (error?.name === 'FileOperationNotSupportedError') { return FileSystemProviderErrorCode.Unavailable; }
	return Object.values(FileSystemProviderErrorCode).find(code => error?.name === `${code} (FileSystemError)`) ?? FileSystemProviderErrorCode.Unknown;
}

export interface IFileReadLimits { readonly size?: number; }

/** Reject as soon as the opened file or the bytes read exceed the requested limit. */
export function assertFileReadSize(size: number, limits?: IFileReadLimits): void {
	if (limits?.size !== undefined && size > limits.size) {
		throw createFileSystemProviderError('File exceeds the read size limit', FileSystemProviderErrorCode.FileTooLarge);
	}
}

export interface IFileReadStreamOptions {
	readonly position?: number;
	readonly length?: number;
	readonly limits?: IFileReadLimits;
}

export interface IReadFileStreamOptions extends IFileReadStreamOptions { }

export interface IFileStreamContent extends IFileStat {
	readonly value: VSBufferReadableStream;
}

export interface IFileOpenOptions { readonly create: boolean; }

export interface IFileSystemProviderWithFileReadStreamCapability extends IFileSystemProvider {
	readFileStream(resource: URI, options: IFileReadStreamOptions, token: CancellationToken): ReadableStreamEvents<Uint8Array>;
}

export interface IFileSystemProviderWithOpenReadWriteCloseCapability extends IFileSystemProvider {
	open(resource: URI, options: IFileOpenOptions): Promise<number>;
	read(fd: number, position: number, data: Uint8Array, offset: number, length: number): Promise<number>;
	write(fd: number, position: number, data: Uint8Array, offset: number, length: number): Promise<number>;
	close(fd: number): Promise<void>;
}

export function hasFileReadStreamCapability(provider: IFileSystemProvider): provider is IFileSystemProviderWithFileReadStreamCapability {
	return (provider.capabilities & FileSystemProviderCapabilities.FileReadStream) !== 0;
}

/** The file changed after a caller read its revision, so the mutation was rejected. */
export class FileRevisionConflictError extends Error {
	constructor(readonly resource: URI) {
		super(`File changed since it was read: ${resource.toString()}`);
		this.name = 'FileRevisionConflictError';
	}
}

/** One direct child returned by a directory read. */
export interface IFileEntry {
	readonly resource: URI;
	readonly name: string;
	readonly kind: FileKind;
}

/** Coarse invalidation reported after workspace files may have changed on disk. */
export interface IFileChangeEvent {
	readonly resources: readonly URI[] | undefined;
}

/** Matches invalidations using the provider's path identity for this batch. */
export class FileChangesEvent implements IFileChangeEvent {
	constructor(readonly resources: readonly URI[] | undefined, private readonly identity: Pick<IExtUri, 'isEqualOrParent'> = extUri) { }

	/** A reported ancestor may invalidate the resource, such as after a directory move. */
	contains(resource: URI): boolean {
		return this.resources?.some(changed => this.identity.isEqualOrParent(resource, changed)) ?? true;
	}

	/** A reported descendant also affects the contents of the resource. */
	affects(resource: URI): boolean {
		return this.resources?.some(changed =>
			this.identity.isEqualOrParent(resource, changed) || this.identity.isEqualOrParent(changed, resource)) ?? true;
	}
}

/** Provider-owned comparison facts, separate from the resource used for storage and display. */
export interface IFilePathIdentity {
	/** Comparison-only spelling, with casing applied separately for each directory's direct children. */
	readonly comparisonResource: URI;
}

/** Providers whose path rules vary by directory prepare facts before synchronous resource comparisons. */
export interface IFileSystemProviderWithPathIdentity extends IFileSystemProvider {
	readonly onDidChangePathIdentity: Event<void>;
	/** Keeps comparison facts available until the consuming resource lifetime ends. */
	retainPathIdentity(resource: URI): IDisposable;
	resolvePathIdentity(resource: URI): Promise<void>;
	getPathIdentity(resource: URI): IFilePathIdentity;
}

export function hasPathIdentityCapability(provider: IFileSystemProvider): provider is IFileSystemProviderWithPathIdentity {
	return 'resolvePathIdentity' in provider && 'getPathIdentity' in provider && 'retainPathIdentity' in provider && 'onDidChangePathIdentity' in provider;
}

/** Codec policy for provider-owned text decoding. Explicit encoding requests omit this policy. */
export interface IFileReadOptions {
	readonly autoGuessEncoding?: boolean;
	readonly candidateGuessEncodings?: readonly string[];
}

/** Operation-scoped reader supplied by an authority narrower than the editor's file service. */
export type FileReadOperation = (resource: URI, encoding: string, options: IFileReadOptions | undefined, signal: AbortSignal) => Promise<IFileContent>;

/** Exact file bytes leased to a consumer on the same backend connection. */
export interface IFileReadSnapshot extends IDisposable {
	readonly resourceId: string;
	readonly revision: string;
	/** Ends the lease after the backend has consumed the resource. */
	complete(): void;
}

export interface IFileReader extends IByteReader, IDisposable { }

/** Storage operations implemented by a runtime or virtual resource provider. */
export interface IFileSystemProvider {
	readonly capabilities: FileSystemProviderCapabilities;
	readonly onDidChangeCapabilities: Event<void>;
	readonly onDidChangeFiles: Event<IFileChangeEvent>;
	watch(resource: URI, options: IWatchOptions): IDisposable;
	stat(resource: URI): Promise<IFileStat>;
	readDirectory(resource: URI): Promise<readonly IFileEntry[]>;
	/** Reads exact stored bytes; the revision continues to identify those bytes across text decoding. */
	readFile(resource: URI, limits?: IFileReadLimits): Promise<IFileBytes>;
	openReadSnapshot?(resource: URI, owner: IResourceApi, signal: AbortSignal): Promise<IFileReadSnapshot | undefined>;
	openFileReader?(resource: URI, signal: AbortSignal): Promise<IFileReader | undefined>;
	/** Text codecs are provider-owned; absence limits this provider to UTF-8. */
	readTextFile?(resource: URI, encoding: string, options?: IFileReadOptions): Promise<IFileContent>;
	writeTextFile?(resource: URI, content: string, encoding: string, options: IFileWriteOptions, signal?: AbortSignal): Promise<IFileWriteResult>;
	writeFile(resource: URI, content: Uint8Array, options: IFileWriteOptions, signal?: AbortSignal): Promise<IFileWriteResult>;
	writeFileStream?(resource: URI, contents: AsyncIterable<Uint8Array>, token: CancellationToken, options: IFileStreamWriteOptions): Promise<void>;
	/** Publishes a new file after consuming exactly the declared bytes. */
	importFile?(resource: URI, contents: AsyncIterable<Uint8Array>, sizeBytes: number, token: CancellationToken): Promise<void>;
	createFile(resource: URI, existing: FileExistingTargetBehavior): Promise<IFileStat>;
	createDirectory(resource: URI): Promise<IFileStat>;
	/** Copies one file or directory, failing if the target exists. */
	copy(source: URI, target: URI): Promise<void>;
	rename(source: URI, target: URI, existing: FileExistingTargetBehavior): Promise<void>;
	delete(resource: URI, missing: FileMissingTargetBehavior, mode: FileDeleteMode): Promise<void>;
	/** Removes a regular file only if the removed entry has the expected content revision. */
	deleteFileIfUnchanged?(resource: URI, expectedRevision: string): Promise<void>;
}

/**
 * A borrowed execution scope for every step and cleanup of a recursive copy.
 * Method tokens cancel the whole copy before dispatch; cleanup omits that token
 * and remains available only while this original connection is alive.
 */
export interface IFileSystemProviderCopyScope extends IDisposable {
	/** Connection lifetime only. Operation tokens can cancel publication without preventing cleanup. */
	readonly token: CancellationToken;
	stat(resource: URI, token?: CancellationToken): Promise<IFileStat>;
	readDirectory(resource: URI, token?: CancellationToken): Promise<readonly IFileEntry[]>;
	readFile(resource: URI, token?: CancellationToken): Promise<IFileBytes>;
	readFileStream?(resource: URI, token: CancellationToken): ReadableStreamEvents<Uint8Array>;
	importFile?(resource: URI, contents: AsyncIterable<Uint8Array>, sizeBytes: number, token: CancellationToken): Promise<void>;
	writeFile(resource: URI, content: Uint8Array, options: IFileWriteOptions, token?: CancellationToken): Promise<IFileWriteResult>;
	createDirectory(resource: URI, token?: CancellationToken): Promise<IFileStat>;
	/** Publishes a staged copy without replacing an existing destination on the pinned connection. */
	rename(source: URI, target: URI, existing: FileExistingTargetBehavior, token?: CancellationToken): Promise<void>;
	delete(resource: URI, missing: FileMissingTargetBehavior, mode: FileDeleteMode, token?: CancellationToken): Promise<void>;
}

/** Providers that route one namespace to replaceable connections pin a copy to its original owner. */
export interface IFileSystemProviderWithCopyScope extends IFileSystemProvider {
	acquireCopyScope(resource: URI): IFileSystemProviderCopyScope;
}

export function hasCopyScopeCapability(provider: IFileSystemProvider): provider is IFileSystemProviderWithCopyScope {
	return 'acquireCopyScope' in provider;
}

/** Routes file operations through explicitly registered resource schemes. */
export interface IFileService {
	readonly _serviceBrand: undefined;
	retainPathIdentity(resource: URI): IDisposable;
	/** Uniform providers need no asynchronous preparation. */
	resolvePathIdentity(resource: URI, signal?: AbortSignal): Promise<void> | undefined;
	getPathIdentity(resource: URI): IFilePathIdentity | undefined;
	readonly onDidChangeFileSystemProviderRegistrations: Event<IFileSystemProviderRegistrationEvent>;
	readonly onDidChangeFileSystemProviderCapabilities: Event<IFileSystemProviderCapabilitiesChangeEvent>;
	/** Comparison facts changed without implying a change to stored file contents. */
	readonly onDidChangeFileSystemProviderPathIdentity: Event<IFileSystemProviderPathIdentityChangeEvent>;
	readonly onDidChangeFiles: Event<FileChangesEvent>;
	/** Releases this caller's watch; equivalent requests may share storage resources. */
	watch(resource: URI, options?: IWatchOptions): IDisposable;
	stat(resource: URI): Promise<IFileStat>;
	readDirectory(resource: URI): Promise<readonly IFileEntry[]>;
	readFile(resource: URI, encoding?: string, options?: IFileReadOptions): Promise<IFileContent>;
	readFileBytes(resource: URI, limits?: IFileReadLimits): Promise<IFileBytes>;
	openReadSnapshot?(resource: URI, owner: IResourceApi, signal: AbortSignal): Promise<IFileReadSnapshot | undefined>;
	/** A seekable reader may own a remote snapshot until disposed. */
	openFileReader(resource: URI, signal: AbortSignal): Promise<IFileReader>;
	readFileStream(resource: URI, options?: IReadFileStreamOptions, token?: CancellationToken): Promise<IFileStreamContent>;
	writeFile(request: IFileWriteRequest, options?: IFileWriteOptions, signal?: AbortSignal): Promise<IFileWriteResult>;
	/** Writes exact bytes; default import options reject existing files, including empty ones. */
	writeFileBytes(resource: URI, bytes: Uint8Array, options?: IFileWriteOptions, signal?: AbortSignal): Promise<IFileWriteResult>;
	/** Replace or create only after the producer finishes successfully. */
	writeFileStream(resource: URI, contents: AsyncIterable<Uint8Array>, token: CancellationToken, options: IFileStreamWriteOptions): Promise<void>;
	importFile(resource: URI, contents: AsyncIterable<Uint8Array>, sizeBytes: number, token: CancellationToken): Promise<void>;
	createFile(resource: URI, existing: FileExistingTargetBehavior): Promise<IFileStat>;
	createDirectory(resource: URI): Promise<IFileStat>;
	copy(source: URI, target: URI, token?: CancellationToken, onProgress?: (increment: number, total: number) => void): Promise<void>;
	rename(source: URI, target: URI, existing: FileExistingTargetBehavior): Promise<void>;
	delete(resource: URI, missing: FileMissingTargetBehavior, mode: FileDeleteMode): Promise<void>;
	deleteFileIfUnchanged(resource: URI, expectedRevision: string): Promise<void>;
	/** One registration per scheme; disposal unregisters it without disposing the caller-owned provider. */
	registerProvider(scheme: string, provider: IFileSystemProvider): IDisposable;
	/** Reports routing availability, which does not imply that the provider's storage is currently accessible. */
	hasProvider(resource: URI): boolean;
	hasCapability(resource: URI, capability: FileSystemProviderCapabilities): boolean;
}

/** Compatibility path for providers that only implement ordinary binary writes. */
export async function bufferFileImport(contents: AsyncIterable<Uint8Array>, sizeBytes: number, token: CancellationToken): Promise<Uint8Array> {
	assertFileReadSize(sizeBytes, { size: 64 * 1024 * 1024 });
	const bytes = new Uint8Array(sizeBytes);
	let offset = 0;
	for await (const chunk of contents) {
		throwIfCancelled(token);
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	throwIfCancelled(token);
	if (offset !== sizeBytes) throw new Error('File size changed during transfer');
	return bytes;
}

export interface IFileSystemProviderRegistrationEvent {
	readonly scheme: string;
	readonly provider: IFileSystemProvider;
	readonly added: boolean;
}

export interface IFileSystemProviderCapabilitiesChangeEvent {
	readonly scheme: string;
	readonly provider: IFileSystemProvider;
}

export interface IFileSystemProviderPathIdentityChangeEvent {
	readonly scheme: string;
	readonly provider: IFileSystemProviderWithPathIdentity;
}

export class FileNotFoundError extends FileSystemProviderError {
	constructor(readonly resource: URI) {
		super(`File does not exist: ${resource.toString()}`, FileSystemProviderErrorCode.FileNotFound);
		this.name = 'FileNotFoundError';
	}
}

export class FileOperationNotSupportedError extends FileSystemProviderError {
	constructor(readonly resource: URI, readonly operation: string) {
		super(`File operation '${operation}' is not supported for ${resource.toString()}`, FileSystemProviderErrorCode.Unavailable);
		this.name = 'FileOperationNotSupportedError';
	}
}

export const IFileService =
	createServiceIdentifier<IFileService>('fileService');
