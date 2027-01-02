import type { ZipSource } from '../../../../base/browser/zip.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { basename } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { IArtifactArchiveService } from '../../../../platform/artifactCatalog/browser/artifactArchiveService.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IDesktopFileDownloadService } from '../../../../platform/files/common/diskFileSystemProviderClient.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { artifactArchiveFiles, createArtifactArchive, openArtifactArchive, readArtifactDirectory, type ArtifactEntries, type ArtifactParts } from './artifactArchive.js';
import type { ArtifactExportFormat } from './artifactExport.js';

const extension = 'ash';
const suffix = '.' + extension;
const filters = [{ name: localize('sessions.artifacts.sourceFileType', 'Ash source file'), extensions: [extension] }];
export const importArtifactCommand = { id: 'sessions.artifacts.import', title: localize2('sessions.artifacts.import', 'Import Ash file…') };

type ArtifactImporter = (services: IInstantiationService, entries: ArtifactEntries, signal: AbortSignal) => Promise<void>;
const importers = new Map<string, ArtifactImporter>();

export function registerArtifactImporter(kind: ChatCreationKind, importer: ArtifactImporter): void {
	if (importers.has(kind)) throw new Error('Duplicate Ash importer for ' + kind);
	importers.set(kind, importer);
}

function validateSource(resource: URI): void {
	if (!basename(resource).toLowerCase().endsWith(suffix)) throw new TypeError(localize('sessions.artifacts.sourceExtension', 'An Ash source file must use the {0} extension.', suffix));
}

export async function importArtifactSource(services: IInstantiationService, source: ZipSource, signal: AbortSignal): Promise<void> {
	await using directory = await services.getOptional(IArtifactArchiveService)?.unpack(source, signal);
	const { kind, entries } = directory ? await readArtifactDirectory(directory.entries) : await openArtifactArchive(source, signal);
	const importer = importers.get(kind);
	if (!importer) throw new TypeError(localize('sessions.artifacts.unsupportedSource', 'Unsupported Ash file type.'));
	signal.throwIfAborted();
	await importer(services, entries, signal);
}

export async function pickArtifactSource(accessor: ServicesAccessor): Promise<void> {
	const services = accessor.get(IInstantiationService);
	const files = accessor.get(IFileService);
	const dialogs = accessor.get(IDialogService);
	const [resource] = await accessor.get(IFileDialogService).showOpenDialog({
		title: importArtifactCommand.title.value, canSelectFiles: true, canSelectFolders: false, canSelectMany: false, filters,
	}) ?? [];
	if (!resource) return;
	try {
		validateSource(resource);
		const signal = new AbortController().signal;
		using reader = await files.openFileReader(resource, signal);
		await importArtifactSource(services, reader, signal);
	} catch (error) {
		await dialogs.error(localize('sessions.artifacts.importFailed', 'Could not import {0}.', basename(resource)), String(error));
	}
}

interface ArtifactSourceProvider {
	readonly kind: ChatCreationKind;
	readonly enabled: boolean;
	save(title: string): Promise<boolean>;
}

/** Only a registered kind can offer an editable round trip. Rendered formats remain independent. */
export function withArtifactSource(formats: readonly ArtifactExportFormat[], source: ArtifactSourceProvider): readonly ArtifactExportFormat[] {
	if (!importers.has(source.kind)) return formats;
	const label = localize('sessions.artifacts.sourceFile', 'Ash source file ({0})', suffix);
	return [...formats, {
		id: 'sessions.artifacts.exportSource', label, property: { value: extension, label },
		get enabled() { return source.enabled; },
		run: () => source.save(label),
	}];
}

export async function saveArtifactSource(services: IInstantiationService, kind: ChatCreationKind, title: string, provide: () => Promise<ArtifactParts | undefined>, signal: AbortSignal, target?: URI): Promise<URI | undefined> {
	const desktop = !target ? services.getOptional(IDesktopFileDownloadService) : undefined;
	if (desktop) {
		return desktop.save(kind + suffix, async output => {
			if (signal.aborted) { output.cancel(); return; }
			const parts = await provide();
			if (!parts || signal.aborted) { output.cancel(); return; }
			await using packed = await services.getOptional(IArtifactArchiveService)?.pack(artifactArchiveFiles(kind, parts), signal);
			const archive = packed ?? createArtifactArchive(kind, parts);
			if (signal.aborted) { output.cancel(); return; }
			for await (const chunk of archive.stream()) {
				if (signal.aborted) { output.cancel(); return; }
				await output.write(VSBuffer.wrap(chunk));
			}
			if (signal.aborted) { output.cancel(); return; }
			await output.finish();
		}, { title, filters, validateTarget: validateSource });
	}
	const resource = target ?? await services.get(IFileDialogService).showSaveDialog({
		title, defaultUri: services.get(IWorkspaceContextService).getWorkspace().folders[0]?.uri.joinPathSegment(kind + suffix), filters,
	});
	if (!resource || signal.aborted) return undefined;
	validateSource(resource);
	const parts = await provide();
	if (!parts || signal.aborted) return undefined;
	await using packed = await services.getOptional(IArtifactArchiveService)?.pack(artifactArchiveFiles(kind, parts), signal);
	const archive = packed ?? createArtifactArchive(kind, parts);
	signal.throwIfAborted();
	using cancellation = CancellationTokenSource.fromAbortSignal(signal);
	await services.get(IFileService).writeFileStream(resource, archive.stream(), cancellation.token, { sizeBytes: archive.size, overwrite: true });
	return resource;
}
