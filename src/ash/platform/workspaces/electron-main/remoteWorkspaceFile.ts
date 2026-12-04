import { isRecord } from '../../../base/common/types.js';
import type { URI } from '../../../base/common/uri.js';
import { FileKind, FileNotFoundError, FileRevisionConflictError, type IFileBytes, type IFileStat, type IFileWriteOptions, type IFileWriteResult } from '../../files/common/files.js';

/** Exact configuration access over the SSH alias chosen by the Desktop host. */
export class RemoteWorkspaceFile {
	constructor(private readonly request: (resource: URI, operation: object, signal?: AbortSignal) => Promise<unknown>) { }

	async readFile(resource: URI): Promise<IFileBytes & { stat: IFileStat; }> {
		const result = await this.request(resource, { operation: 'read' });
		const file = parseFileResult(resource, result);
		if (!isRecord(result) || typeof result.content !== 'string') throw new TypeError('Invalid remote workspace file contents');
		return { ...file, resource, bytes: new TextEncoder().encode(result.content) };
	}

	async writeFile(resource: URI, bytes: Uint8Array, options: IFileWriteOptions): Promise<IFileWriteResult> {
		return parseFileResult(resource, await this.request(resource, {
			operation: 'write', content: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
			create: options.create, overwrite: options.overwrite, expectedRevision: options.expectedRevision,
		}));
	}

	async waitForChange(resource: URI, revision: string | null, signal: AbortSignal): Promise<string | null> {
		const result = await this.request(resource, { operation: 'waitForChange', revision }, signal);
		parseError(resource, result);
		if (!isRecord(result) || (result.revision !== null && !isRevision(result.revision))) throw new TypeError('Invalid remote workspace file revision');
		return result.revision;
	}
}

function isRevision(value: unknown): value is string {
	return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
}

function parseFileResult(resource: URI, value: unknown): IFileWriteResult & { stat: IFileStat; } {
	parseError(resource, value);
	if (!isRecord(value) || value.file_type !== 'File' || !isRevision(value.revision) || typeof value.size_bytes !== 'number' || !Number.isSafeInteger(value.size_bytes) || value.size_bytes < 0 || typeof value.readonly !== 'boolean' || (value.modified_at_millis !== null && typeof value.modified_at_millis !== 'number')) {
		throw new TypeError('Invalid remote workspace file metadata');
	}
	return { revision: value.revision, stat: { kind: FileKind.File, resource, readonly: value.readonly, sizeBytes: value.size_bytes, modifiedAtMillis: value.modified_at_millis ?? 0 } };
}

function parseError(resource: URI, value: unknown): void {
	if (!isRecord(value) || value.error === undefined) return;
	if (value.error === 'notFound') throw new FileNotFoundError(resource);
	if (value.error === 'revisionConflict') throw new FileRevisionConflictError(resource);
	if (value.error === 'fileError' && typeof value.message === 'string') throw new Error(value.message);
	throw new TypeError('Invalid remote workspace file error');
}
