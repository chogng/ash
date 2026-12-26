import { withAbortSignal, CancellationTokenSource, CancellationToken } from '../../../../base/common/cancellation.js';
import { ITextFileService } from '../../textfile/common/textfiles.js';
import { exceedsLanguageDocumentBudget, languageDocumentDelay, largeDocumentLength } from './languageDocumentBudget.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, combinedDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { type URI } from '../../../../base/common/uri.js';
import { Position } from '../../../../editor/common/core/position.js';
import { Range } from '../../../../editor/common/core/range.js';
import { LanguageDiagnosticSeverity, type LanguageDiagnostic, type LanguageDiagnosticsPublisher, type LanguageLocationRequest } from '../../../../editor/common/languages.js';
import type { ITextModel } from '../../../../editor/common/model.js';
import type { TextModelChange } from '../../../../editor/common/core/textChange.js';
import { type TextModel } from '../../../../editor/common/model/textModel.js';
import { IServerEventApi } from '../../../../platform/agentHost/common/appServerApi.js';
import { AppServerRemoteError } from '../../../../platform/agentHost/common/appServerError.js';
import { workspaceResourceFromPath } from '../../../../platform/workspace/common/workspace.js';
import { type ILanguageApi } from '../../../../platform/language/common/languageApi.js';
import { workspaceRelativePath, IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { type AppServerErrorName, type LanguageCodeActionDiagnosticDto, type LanguageDiagnosticsNotification, type LanguageDocumentEditDto } from '../../../../../../.build/protocol/typescript/index.js';
import { maxOverlayBytes, type ICodeIntelligenceDocumentService } from '../../codeIntelligence/common/codeIntelligenceDocumentService.js';
import { AppServerLanguageSupport } from './appServerLanguageSupport.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { languageWorkspaceDirId, resolveAppServerLanguageDirAccess } from './appServerLanguageWorkspace.js';
import { type ILanguageDiagnosticsService, type LanguageDiagnosticSnapshot } from '../common/languageDiagnosticsService.js';

const SYNCHRONIZE_DELAY_MS = 150;
const UNSUPPORTED_DIAGNOSTIC_ERROR_NAMES: ReadonlySet<AppServerErrorName> = new Set(['LanguageServiceUnavailable', 'PermissionRequired']);

interface PullDiagnosticCapabilities {
	readonly server: string;
	readonly supported: boolean;
}

interface ServerDiagnosticSnapshot extends LanguageDiagnosticSnapshot {
	readonly pullCapabilities?: PullDiagnosticCapabilities;
}

interface PendingEdits {
	readonly baseRevision: number;
	revision: number;
	readonly edits: LanguageDocumentEditDto[];
	insertedLength: number;
}

// Model offsets in a transaction refer to its original text. Apply disjoint
// replacements from right to left, then advance to the next version.
function appendEdits(batch: PendingEdits, change: TextModelChange): boolean {
	if (change.version !== batch.revision + 1 || change.isEolChange || !change.changes.length || change.changes.length + batch.edits.length > 256) return false;
	const edits = change.changes.length === 1 ? change.changes : [...change.changes].sort((a, b) => b.rangeOffset - a.rangeOffset);
	let right = Infinity;
	for (const { rangeOffset, rangeLength, text } of edits) {
		batch.insertedLength += text.length;
		if (batch.insertedLength > 256 * 1024 || rangeOffset + rangeLength > right || rangeOffset === right || /[\uD800-\uDFFF]/u.test(text)) return false;
		right = rangeOffset;
		const previous = batch.edits.at(-1);
		if (!rangeLength && previous && previous.startOffset + previous.text.length === rangeOffset) {
			// One continuous typing burst can be sent as a single LSP change.
			previous.text += text;
		} else {
			batch.edits.push({ startOffset: rangeOffset, endOffset: rangeOffset + rangeLength, text });
		}
	}
	batch.revision = change.version;
	return true;
}

interface LanguageDocumentEntry {
	readonly resource: URI;
	dirId: string;
	wireWorkspaceFolderId?: string;
	path: string;
	languageId: string;
	languageGeneration: number;
	readonly model: TextModel;
	pendingEdits: PendingEdits | undefined;
	acknowledgedRevision: number | undefined;
	modelListener: IDisposable;
	references: number;
	timer: ReturnType<typeof setTimeout> | undefined;
	queue: Promise<void>;
	languageSynchronized: boolean;
	languageSynchronizationInFlight: boolean;
	codeIntelligenceSynchronized: boolean;
	pullRequest: CancellationTokenSource | undefined;
}

interface PublishedDiagnostics {
	readonly resource: URI;
	snapshot: LanguageDiagnosticSnapshot;
}

/** Synchronizes open Code models and aggregates current diagnostics by revision. */
export class AppServerLanguageDiagnosticsService extends Disposable implements ILanguageDiagnosticsService {
	private readonly entries = new Map<string, LanguageDocumentEntry>();
	private readonly pendingCloses = new Map<string, Promise<void>>();
	private readonly serverSnapshots = new Map<string, ServerDiagnosticSnapshot>();
	private readonly pullCapabilities = new Map<string, PullDiagnosticCapabilities>();
	private readonly workspaceServerKeys = new Set<string>();
	private readonly publishedDiagnostics = new Map<number, PublishedDiagnostics>();
	private readonly diagnosticRefreshes = new Set<LanguageDocumentEntry>();
	private readonly changeEmitter = this._register(new Emitter<URI>());
	private nextPublisherId = 1;
	private workspaceDiagnosticsQueued = false;
	private workspaceDiagnosticsRequest: CancellationTokenSource | undefined;
	private permissionRefreshQueued = false;
	private permissionRefreshGeneration = 0;
	private languageAllowed = false;
	private support = new AppServerLanguageSupport();
	private permissionQueue = Promise.resolve();
	private alive = true;
	private started = false;
	readonly onDidChangeDiagnostics = this.changeEmitter.event;

	constructor(
		private readonly api: ILanguageApi,
		private readonly codeIntelligenceDocuments: ICodeIntelligenceDocumentService | undefined,
		private readonly checkWorkspaceTrust: boolean,
		@IServerEventApi events: IServerEventApi,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly workspaceTrust: IWorkspaceTrustManagementService,
		@ITextFileService textFiles: ITextFileService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		this._register(textFiles.onDidSave(event => {
			const entry = this.entries.get(event.resource.toString());
			if (!entry || !this.languageAllowed || entry.references === 0) return;
			if (entry.timer !== undefined) clearTimeout(entry.timer);
			entry.timer = undefined;
			this.enqueueSynchronization(entry, event.content);
		}));
		const subscription = events.subscribe(event => {
			if (event.method === 'language/diagnostics') this.acceptDiagnostics(event.params);
			if (event.method === 'language/diagnosticsRefresh') {
				const dirId = event.params.dirId ?? this.workspace.getWorkspace().folders[0]?.id;
				const queued = this.diagnosticRefreshes.size > 0;
				for (const entry of this.entries.values()) {
					const capabilities = this.pullCapabilities.get(`${entry.dirId}:${entry.languageId}`);
					if (entry.dirId === dirId && capabilities?.supported && capabilities.server === event.params.server) this.diagnosticRefreshes.add(entry);
				}
				if (!queued && this.diagnosticRefreshes.size > 0) queueMicrotask(() => {
					const entries = [...this.diagnosticRefreshes];
					this.diagnosticRefreshes.clear();
					if (this.alive) for (const entry of entries) this.schedule(entry, true);
				});
			}
			if (event.method === 'language/serverCapabilities') {
				const dirId = event.params.dirId ?? this.workspace.getWorkspace().folders[0]?.id;
				if (dirId) for (const languageId of event.params.languageIds) this.updatePullCapabilities(`${dirId}:${languageId}`, { server: event.params.server, supported: event.params.features.includes('pullDiagnostics') });
			}
			if (event.method === 'language/serverState' && event.params.state.type !== 'ready') {
				const dirId = event.params.dirId ?? this.workspace.getWorkspace().folders[0]?.id;
				for (const [key, capabilities] of this.pullCapabilities) {
					if (key.startsWith(`${dirId}:`) && capabilities.server === event.params.server) this.updatePullCapabilities(key, undefined);
				}
			}
			if (event.method === 'extensions/changed' || event.method === 'config/changed') this.queuePermissionRefresh('catalog');
		});
		this._register(toDisposable(() => subscription.dispose()));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('rust-analyzer')) this.queuePermissionRefresh('catalog');
		}));
		if (checkWorkspaceTrust) {
			this._register(workspaceTrust.onDidChangeTrustedFolders(() => this.queuePermissionRefresh()));
			this._register(workspaceTrust.addWorkspaceTrustTransitionParticipant({
				participate: async () => {
					this.queuePermissionRefresh();
					await Promise.resolve();
					await this.permissionQueue;
				}
			}));
		}
		this._register(workspace.onDidChangeWorkspace(() => {
			this.clearPullCapabilities();
			this.languageAllowed = false;
			this.support = new AppServerLanguageSupport();
			for (const entry of this.entries.values()) {
				entry.pullRequest?.dispose(true);
				if (entry.timer !== undefined) clearTimeout(entry.timer);
				entry.timer = undefined;
				// Drain the old binding before changing its relative path. A backend
				// reply already in flight must be closed under that original identity.
				entry.queue = entry.queue.catch(() => undefined).then(async () => {
					await this.closeEntry(entry);
					entry.acknowledgedRevision = undefined;
					entry.pendingEdits = undefined;
					const target = this.workspaceTarget(entry.resource);
					if (target) {
						entry.dirId = target.dirId;
						entry.path = target.path;
						entry.wireWorkspaceFolderId = languageWorkspaceDirId(target.dirId, this.workspace.getWorkspace().folders.length);
					}
				});
			}
			this.clearServerDiagnostics();
			this.queuePermissionRefresh();
		}));
		this._register(toDisposable(() => {
			this.alive = false;
			this.workspaceDiagnosticsQueued = false;
			this.workspaceDiagnosticsRequest?.dispose(true);
			this.clearPullCapabilities();
			for (const entry of this.entries.values()) {
				if (entry.timer !== undefined) clearTimeout(entry.timer);
				entry.modelListener.dispose();
			}
			this.entries.clear();
			this.pendingCloses.clear();
			this.diagnosticRefreshes.clear();
			this.serverSnapshots.clear();
			this.workspaceServerKeys.clear();
			this.publishedDiagnostics.clear();
		}));
	}

	/** Initial workspace diagnostics must use the same loaded settings as restored editors. */
	start(): void {
		if (this.started || !this.alive) return;
		this.started = true;
		this.queuePermissionRefresh();
	}

	acquire(resource: URI, languageId: string, model: TextModel): IDisposable {
		const target = this.workspaceTarget(resource);
		const key = resource.toString();
		const existing = this.entries.get(key);
		if (existing && (existing.model !== model || existing.languageId !== languageId)) throw new Error('One language document resource cannot bind multiple models or languages');
		if (!target || model.largeFile.tooLargeForSynchronization) return Disposable.None;
		if (existing) {
			existing.references += 1;
			return toDisposable(() => this.release(key, existing));
		}
		const entry: LanguageDocumentEntry = {
			resource,
			dirId: target.dirId,
			wireWorkspaceFolderId: languageWorkspaceDirId(target.dirId, this.workspace.getWorkspace().folders.length),
			path: target.path,
			languageId,
			languageGeneration: 0,
			model,
			pendingEdits: undefined,
			acknowledgedRevision: undefined,
			modelListener: Disposable.None,
			references: 1,
			timer: undefined,
			queue: this.pendingCloses.get(key) ?? Promise.resolve(),
			languageSynchronized: false,
			languageSynchronizationInFlight: false,
			codeIntelligenceSynchronized: false,
			pullRequest: undefined,
		};
		entry.modelListener = this.listenToModel(entry);
		this.entries.set(key, entry);
		this.workspaceServerKeys.delete(key);
		const previous = this.serverSnapshots.get(key);
		// Providers can open the server document while the model is being resolved,
		// before an editor acquires it. Keep that push only for the acquired revision.
		if (previous && previous.revision !== model.version) {
			this.serverSnapshots.delete(key);
			this.changeEmitter.fire(resource);
		}
		// Do not serialize two full snapshots in the first render task.
		this.schedule(entry, model.getValueLength() < largeDocumentLength);
		return toDisposable(() => this.release(key, entry));
	}

	private listenToModel(entry: LanguageDocumentEntry): IDisposable {
		return combinedDisposable(
			entry.model.onDidChangeContent(change => {
				if (entry.pendingEdits && !appendEdits(entry.pendingEdits, change)) entry.pendingEdits = undefined;
				// A result for the previous text must not hold up the next synchronization.
				entry.pullRequest?.dispose(true);
				this.schedule(entry, false);
			}),
			entry.model.onDidChangeLanguage(event => {
				if (entry.languageId === event.newLanguage) return;
				entry.languageId = event.newLanguage;
				entry.languageGeneration += 1;
				entry.pendingEdits = undefined;
				entry.acknowledgedRevision = undefined;
				entry.pullRequest?.dispose(true);
				const key = entry.resource.toString();
				if (this.serverSnapshots.delete(key)) this.changeEmitter.fire(entry.resource);
				// Drain the previous language before reopening this path. Its last
				// synchronization may still be in flight, even at the same text revision.
				entry.queue = entry.queue.catch(() => undefined).then(async () => {
					if (this.alive && this.entries.get(key) === entry) await this.closeEntry(entry);
				});
				this.schedule(entry, true);
			}),
		);
	}

	getDiagnostics(resource: URI): LanguageDiagnosticSnapshot | undefined {
		return this.mergeDiagnostics(resource);
	}

	getPendingDocumentClose(resource: URI): Promise<void> | undefined {
		return this.pendingCloses.get(resource.toString());
	}

	isAwaitingServerDiagnostics(model: ITextModel, revision: number): boolean {
		const key = model.uri.toString();
		const entry = this.entries.get(key);
		return this.languageAllowed && !!entry && entry.references > 0 && entry.model === model
			&& entry.acknowledgedRevision === revision && this.serverSnapshots.get(key)?.revision !== revision;
	}

	isDocumentSynchronized(request: LanguageLocationRequest): boolean {
		const entry = this.entries.get(request.resource.toString());
		return this.languageAllowed && !!entry && entry.references > 0 && entry.model === request.model
			&& entry.languageId === request.languageId && entry.model.version === request.snapshot.version
			&& entry.acknowledgedRevision === request.snapshot.version;
	}

	getAllDiagnostics(): readonly LanguageDiagnosticSnapshot[] {
		const resources = new Map<string, URI>();
		for (const snapshot of this.serverSnapshots.values()) resources.set(snapshot.resource.toString(), snapshot.resource);
		for (const published of this.publishedDiagnostics.values()) resources.set(published.resource.toString(), published.resource);
		return Object.freeze([...resources.values()].flatMap(resource => {
			const snapshot = this.mergeDiagnostics(resource);
			return snapshot ? [snapshot] : [];
		}));
	}

	createPublisher(resource: URI): LanguageDiagnosticsPublisher {
		const id = this.nextPublisherId++;
		let disposed = false;
		return toDisposablePublisher(
			(revision, diagnostics) => {
				if (disposed) throw new ReferenceError('Language diagnostics publisher is already disposed');
				if (!Number.isSafeInteger(revision) || revision < 1) throw new RangeError('Language diagnostics revision must be a positive safe integer');
				const snapshot = Object.freeze({ resource, revision, diagnostics: Object.freeze([...diagnostics]) });
				const current = this.publishedDiagnostics.get(id)?.snapshot;
				if (current?.revision === revision && equalDiagnostics(current.diagnostics, snapshot.diagnostics)) return;
				this.publishedDiagnostics.set(id, { resource, snapshot });
				this.changeEmitter.fire(resource);
			},
			() => {
				if (disposed) return;
				disposed = true;
				if (this.publishedDiagnostics.delete(id)) this.changeEmitter.fire(resource);
			},
		);
	}

	private schedule(entry: LanguageDocumentEntry, immediate: boolean): void {
		if (!this.languageAllowed || entry.references === 0 || this.entries.get(entry.resource.toString()) !== entry) return;
		if (entry.timer !== undefined) clearTimeout(entry.timer);
		if (immediate) {
			entry.timer = undefined;
			this.enqueueSynchronization(entry);
			return;
		}
		// The large-file delay amortizes full snapshots. A bounded delta
		// against a confirmed revision costs the same as a small edit.
		const batch = entry.pendingEdits;
		const delay = batch?.edits.length && batch.baseRevision === entry.acknowledgedRevision
			? SYNCHRONIZE_DELAY_MS
			: Math.max(SYNCHRONIZE_DELAY_MS, languageDocumentDelay(entry.model.getValueLength()));
		entry.timer = setTimeout(() => {
			entry.timer = undefined;
			this.enqueueSynchronization(entry);
		}, delay);
	}

	private enqueueSynchronization(entry: LanguageDocumentEntry, savedText?: string): void {
		if (!this.languageAllowed) return;
		// Resolve the current root once per batch, including explicit saves.
		const target = this.workspaceTarget(entry.resource);
		if (target?.dirId !== entry.dirId || target.path !== entry.path) return;
		const generation = this.permissionRefreshGeneration;
		const languageGeneration = entry.languageGeneration;
		const snapshot = entry.model.createVersionedSnapshot();
		const pending = entry.pendingEdits;
		entry.pendingEdits = { baseRevision: snapshot.version, revision: snapshot.version, edits: [], insertedLength: 0 };
		const current = () => this.languageAllowed && generation === this.permissionRefreshGeneration && languageGeneration === entry.languageGeneration && entry.references > 0 && this.entries.get(entry.resource.toString()) === entry;
		entry.queue = entry.queue.catch(() => undefined).then(async () => {
			if (!current()) return;
			const identity = { ...(entry.wireWorkspaceFolderId ? { dirId: entry.wireWorkspaceFolderId } : {}), path: entry.path, languageId: entry.languageId, revision: snapshot.version };
			const edits = pending && pending.baseRevision === entry.acknowledgedRevision && pending.revision === snapshot.version && pending.edits.length ? pending : undefined;
			let text: string | undefined;
			const fullDocument = () => ({ ...identity, text: text ??= snapshot.getText() });
			const overlay = this.canSynchronizeCodeIntelligence(entry) ? this.codeIntelligenceDocuments : undefined;
			const oversizedOverlay = snapshot.length > maxOverlayBytes;
			if ((!edits || (overlay && !oversizedOverlay)) && exceedsLanguageDocumentBudget(fullDocument().text)) return;
			const synchronize = async () => {
				if (edits) {
					const { applied } = await this.api.synchronizeEdits({ ...identity, baseRevision: edits.baseRevision, edits: edits.edits });
					if (applied) return true;
					if (!current() || exceedsLanguageDocumentBudget(fullDocument().text)) return false;
				}
				await this.api.synchronize({ document: fullDocument() });
				return true;
			};
			const languageSynchronized = this.support.supports(entry.dirId, entry.languageId);
			const key = `${entry.dirId}:${entry.languageId}`;
			const capabilitiesBeforeSync = this.pullCapabilities.get(key);
			let codeIntelligenceSynchronized = false;
			let languageResult: PromiseSettledResult<boolean>;
			entry.languageSynchronizationInFlight = languageSynchronized;
			try {
				[languageResult] = await Promise.allSettled([
					languageSynchronized ? synchronize() : false,
					overlay && (oversizedOverlay ? overlay.close(entry.path) : overlay.synchronize(fullDocument()))
						.then(() => { codeIntelligenceSynchronized = !oversizedOverlay; }).catch(reportCodeIntelligenceSynchronizationError),
				]);
			} finally {
				entry.languageSynchronizationInFlight = false;
			}
			// Losing provider support does not close its backend document. Retain
			// that ownership until closeEntry drains the old language binding.
			entry.languageSynchronized ||= languageResult.status === 'fulfilled' && languageResult.value;
			if (current()) entry.acknowledgedRevision = languageResult.status === 'fulfilled' && languageResult.value ? snapshot.version : undefined;
			entry.codeIntelligenceSynchronized ||= codeIntelligenceSynchronized;
			if (languageResult.status === 'rejected') {
				// A replacement may announce pull diagnostics before an older sync fails.
				const capabilities = this.pullCapabilities.get(key);
				if (capabilities?.supported && capabilities !== capabilitiesBeforeSync
					&& generation === this.permissionRefreshGeneration && languageGeneration === entry.languageGeneration) {
					this.schedule(entry, true);
				}
				throw languageResult.reason;
			}
			if (!current() || !languageResult.value) return;
			if (savedText !== undefined) {
				await this.api.save({ ...(entry.wireWorkspaceFolderId ? { dirId: entry.wireWorkspaceFolderId } : {}), path: entry.path, text: savedText });
			}
			const capabilities = this.pullCapabilities.get(key);
			// Synchronization and push diagnostics work even when pull is absent.
			if (capabilities?.supported) {
				const request = entry.pullRequest = new CancellationTokenSource();
				try {
					const report = await withAbortSignal(request.token, signal => this.api.documentDiagnostics({ document: fullDocument() }, { signal }));
					if (!this.alive || request.token.isCancellationRequested || generation !== this.permissionRefreshGeneration || languageGeneration !== entry.languageGeneration || entry.references === 0 || this.pullCapabilities.get(key) !== capabilities) return;
					if (report.kind === 'full') this.acceptDiagnostics({ ...(entry.wireWorkspaceFolderId ? { dirId: entry.wireWorkspaceFolderId } : {}), path: entry.path, revision: report.revision, diagnostics: report.diagnostics }, capabilities);
				} catch (error) {
					if (!request.token.isCancellationRequested && !isUnsupportedDiagnosticPull(error)) throw error;
				} finally {
					request.dispose();
					if (entry.pullRequest === request) entry.pullRequest = undefined;
				}
			}
			this.queueWorkspaceDiagnostics();
		}).catch(error => { if (this.alive) reportLanguageSynchronizationError(error); });
	}

	private queueWorkspaceDiagnostics(): void {
		if (!this.alive || !this.languageAllowed || this.workspaceDiagnosticsQueued || !this.hasWorkspaceFolder()) return;
		this.workspaceDiagnosticsQueued = true;
		queueMicrotask(() => {
			// Keep one pending refresh while a sweep is running. File synchronizations can
			// finish on different ticks, so microtask coalescing alone still starts parallel sweeps.
			if (!this.alive || this.workspaceDiagnosticsRequest) return;
			this.workspaceDiagnosticsQueued = false;
			if (!this.languageAllowed || !this.hasWorkspaceFolder()) return;
			const request = this.workspaceDiagnosticsRequest = new CancellationTokenSource();
			void this.refreshWorkspaceDiagnostics(request.token).catch(error => {
				if (this.alive && !request.token.isCancellationRequested) reportLanguageSynchronizationError(error);
			}).finally(() => {
				request.dispose();
				this.workspaceDiagnosticsRequest = undefined;
				if (this.workspaceDiagnosticsQueued) {
					this.workspaceDiagnosticsQueued = false;
					this.queueWorkspaceDiagnostics();
				}
			});
		});
	}

	private updatePullCapabilities(key: string, next: PullDiagnosticCapabilities | undefined): void {
		const previous = this.pullCapabilities.get(key);
		if (previous?.server === next?.server && previous?.supported === next?.supported) return;
		if (next) this.pullCapabilities.set(key, next);
		else this.pullCapabilities.delete(key);
		for (const entry of this.entries.values()) {
			if (`${entry.dirId}:${entry.languageId}` !== key) continue;
			entry.pullRequest?.dispose(true);
			const resourceKey = entry.resource.toString();
			if (this.serverSnapshots.get(resourceKey)?.pullCapabilities) {
				this.serverSnapshots.delete(resourceKey);
				this.changeEmitter.fire(entry.resource);
			}
			// A successful in-flight synchronization will read the new capabilities itself.
			if (next?.supported && !entry.languageSynchronizationInFlight
				&& this.support.supports(entry.dirId, entry.languageId, next.server)) {
				this.schedule(entry, true);
			}
		}
	}

	private clearPullCapabilities(): void {
		for (const key of this.pullCapabilities.keys()) this.updatePullCapabilities(key, undefined);
	}

	private async refreshWorkspaceDiagnostics(token: CancellationToken): Promise<void> {
		if (!this.languageAllowed || !this.hasWorkspaceFolder()) return;
		const generation = this.permissionRefreshGeneration;
		const next = new Map<string, LanguageDiagnosticSnapshot>();
		let supported = false;
		for (const folder of this.workspace.getWorkspace().folders) {
			for (const languageId of this.support.workspaceLanguageIds(folder.id)) {
				if (!this.alive || token.isCancellationRequested || !this.languageAllowed || generation !== this.permissionRefreshGeneration || !this.hasWorkspaceFolder()) return;
				try {
					const dirId = languageWorkspaceDirId(folder.id, this.workspace.getWorkspace().folders.length);
					const report = await withAbortSignal(token, signal => this.api.directoryDiagnostics({ ...(dirId ? { dirId } : {}), languageId }, { signal }));
					if (token.isCancellationRequested || generation !== this.permissionRefreshGeneration) return;
					if (!report.supported) continue;
					supported = true;
					for (const snapshot of report.snapshots) {
						const resource = workspaceResourceFromPath(folder.uri, snapshot.path);
						if (!resource) continue;
						const key = resource.toString();
						const diagnostics = snapshot.diagnostics.flatMap(diagnostic => projectWorkspaceDiagnostic(diagnostic));
						const combined = deduplicateDiagnostics([...(next.get(key)?.diagnostics ?? []), ...diagnostics]);
						next.set(key, Object.freeze({ resource, revision: 0, diagnostics: Object.freeze(combined) }));
					}
				} catch (error) {
					if (this.alive && !token.isCancellationRequested && generation === this.permissionRefreshGeneration && !isUnsupportedDiagnosticPull(error)) reportLanguageSynchronizationError(error);
				}
			}
		}
		if (!this.alive || token.isCancellationRequested || this.workspaceDiagnosticsQueued || generation !== this.permissionRefreshGeneration) return;
		if (!supported) return;
		const changed = new Map<string, URI>();
		for (const key of this.workspaceServerKeys) {
			const resource = this.serverSnapshots.get(key)?.resource;
			if (resource) changed.set(key, resource);
			this.serverSnapshots.delete(key);
		}
		this.workspaceServerKeys.clear();
		for (const [key, snapshot] of next) {
			if (this.entries.has(key) || this.pendingCloses.has(key)) continue;
			this.serverSnapshots.set(key, snapshot);
			this.workspaceServerKeys.add(key);
			changed.set(key, snapshot.resource);
		}
		for (const resource of changed.values()) this.changeEmitter.fire(resource);
	}

	private clearServerDiagnostics(): void {
		const changed = [...this.serverSnapshots.values()].map(snapshot => snapshot.resource);
		this.serverSnapshots.clear();
		this.workspaceServerKeys.clear();
		for (const resource of changed) this.changeEmitter.fire(resource);
	}

	private queuePermissionRefresh(reason: 'access' | 'catalog' = 'access'): void {
		if (!this.alive || !this.started) return;
		this.permissionRefreshGeneration += 1;
		this.workspaceDiagnosticsRequest?.dispose(true);
		for (const entry of this.entries.values()) entry.pullRequest?.dispose(true);
		if (reason === 'access') {
			this.languageAllowed = false;
			// Hide cached results until the current folder's authority is revalidated.
			// A grant change for another window must not discard these snapshots.
			for (const snapshot of [...this.serverSnapshots.values()]) this.changeEmitter.fire(snapshot.resource);
		}
		if (this.permissionRefreshQueued) return;
		this.permissionRefreshQueued = true;
		queueMicrotask(() => {
			this.permissionRefreshQueued = false;
			const generation = this.permissionRefreshGeneration;
			this.permissionQueue = this.permissionQueue.catch(() => undefined).then(() => this.refreshDirAccess(generation)).catch(reportDirAccessRefreshError);
		});
	}

	private async refreshDirAccess(generation: number): Promise<void> {
		const openQueues = [...this.entries.values()].map(entry => entry.queue);
		await Promise.all([...this.pendingCloses.values(), ...openQueues]);
		const access = await resolveAppServerLanguageDirAccess(this.workspace, this.workspaceTrust, this.checkWorkspaceTrust);
		if (!this.alive || generation !== this.permissionRefreshGeneration || this.workspace.getWorkspace().id !== access.workspaceId) return;
		const support = access.allowed ? await AppServerLanguageSupport.read(this.api, this.workspace, this.configuration) : new AppServerLanguageSupport();
		if (!this.alive || generation !== this.permissionRefreshGeneration || this.workspace.getWorkspace().id !== access.workspaceId) return;
		const previous = this.support;
		const wasAllowed = this.languageAllowed;
		this.support = support;
		this.languageAllowed = access.allowed;
		// Unchanged servers may return unchanged pull reports or send no new push.
		// Retire results by their document's routes, not another language's catalog changes.
		for (const [key, snapshot] of this.serverSnapshots) {
			const entry = this.entries.get(key);
			const unchanged = entry ? support.hasSameServers(previous, entry.dirId, entry.languageId) : support.equals(previous);
			if (!access.allowed || !unchanged) {
				this.serverSnapshots.delete(key);
				this.workspaceServerKeys.delete(key);
				this.changeEmitter.fire(snapshot.resource);
			} else if (!wasAllowed) {
				this.changeEmitter.fire(snapshot.resource);
			}
		}
		for (const [key, capabilities] of this.pullCapabilities) {
			const folder = this.workspace.getWorkspace().folders.find(folder => key.startsWith(`${folder.id}:`));
			if (!folder || !support.supports(folder.id, key.slice(folder.id.length + 1), capabilities.server)) this.updatePullCapabilities(key, undefined);
		}
		if (!access.allowed) {
			for (const entry of this.entries.values()) {
				if (entry.timer !== undefined) clearTimeout(entry.timer);
				entry.timer = undefined;
				entry.pendingEdits = undefined;
				entry.acknowledgedRevision = undefined;
				entry.languageSynchronized = false;
				entry.codeIntelligenceSynchronized = false;
			}
			return;
		}
		for (const entry of this.entries.values()) {
			this.schedule(entry, true);
		}
		this.queueWorkspaceDiagnostics();
	}

	private hasWorkspaceFolder(): boolean {
		return this.workspace.getWorkspace().folders.length > 0;
	}

	private release(key: string, entry: LanguageDocumentEntry): void {
		if (this.entries.get(key) !== entry || entry.references === 0) return;
		entry.references -= 1;
		if (entry.references > 0) return;
		this.entries.delete(key);
		this.diagnosticRefreshes.delete(entry);
		// The editor can reattach immediately. Backend work for the new binding
		// waits for the old requests and the path-scoped close to finish.
		const close = entry.queue.catch(() => undefined).then(async () => {
			// Releasing an editor can queue this close during Workbench disposal.
			// The connection is gone by the next microtask; only a live owner may send it.
			if (!this.alive) return;
			await this.closeEntry(entry);
		}).catch(error => { if (this.alive) reportLanguageSynchronizationError(error); }).finally(() => {
			if (this.pendingCloses.get(key) === close) {
				this.pendingCloses.delete(key);
				this.queueWorkspaceDiagnostics();
			}
		});
		this.pendingCloses.set(key, close);
		entry.pullRequest?.dispose(true);
		if (entry.timer !== undefined) {
			clearTimeout(entry.timer);
			entry.timer = undefined;
		}
		entry.modelListener.dispose();
		if (this.serverSnapshots.delete(key)) this.changeEmitter.fire(entry.resource);
	}

	private acceptDiagnostics(notification: LanguageDiagnosticsNotification, pullCapabilities?: PullDiagnosticCapabilities): void {
		if (!this.alive || !this.languageAllowed) return;
		const folders = this.workspace.getWorkspace().folders;
		const folder = notification.dirId
			? folders.find(folder => folder.id === notification.dirId)
			: folders.length === 1 ? folders[0] : undefined;
		if (!folder) return;
		const resource = workspaceResourceFromPath(folder.uri, notification.path);
		if (!resource) return;
		const key = resource.toString();
		if (this.pendingCloses.has(key)) return;
		const entry = this.entries.get(key);
		if (entry && (entry.references === 0 || !this.support.supports(entry.dirId, entry.languageId) || notification.revision > entry.model.version)) return;
		if (!entry && this.support.workspaceLanguageIds(folder.id).length === 0) return;
		const current = this.serverSnapshots.get(key);
		if (current && current.revision > notification.revision) return;
		const diagnostics = notification.diagnostics.flatMap(diagnostic => entry ? projectDiagnostic(diagnostic, entry.model) : projectWorkspaceDiagnostic(diagnostic));
		if (current?.revision === notification.revision && equalDiagnostics(current.diagnostics, diagnostics)) {
			// An identical push takes ownership so withdrawing pull cannot clear it.
			if (!pullCapabilities && current.pullCapabilities) this.serverSnapshots.set(key, Object.freeze({ resource, revision: notification.revision, diagnostics: current.diagnostics }));
			return;
		}
		this.serverSnapshots.set(key, Object.freeze({ resource, revision: notification.revision, diagnostics: Object.freeze(diagnostics), ...(pullCapabilities ? { pullCapabilities } : {}) }));
		this.workspaceServerKeys.delete(key);
		this.changeEmitter.fire(resource);
	}

	private mergeDiagnostics(resource: URI): LanguageDiagnosticSnapshot | undefined {
		const key = resource.toString();
		const candidates = [...this.publishedDiagnostics.values()].filter(candidate => candidate.resource.toString() === key).map(candidate => candidate.snapshot);
		const server = this.languageAllowed ? this.serverSnapshots.get(key) : undefined;
		if (server) candidates.push(server);
		if (candidates.length === 0) return undefined;
		const revision = Math.max(...candidates.map(candidate => candidate.revision));
		const diagnostics = deduplicateDiagnostics(candidates.filter(candidate => candidate.revision === revision).flatMap(candidate => candidate.diagnostics));
		return Object.freeze({ resource, revision, diagnostics: Object.freeze(diagnostics) });
	}

	private workspaceTarget(resource: URI): { readonly dirId: string; readonly path: string; } | undefined {
		let match: { readonly dirId: string; readonly path: string; readonly rootLength: number; } | undefined;
		for (const folder of this.workspace.getWorkspace().folders) {
			try {
				const path = workspaceRelativePath(folder.uri, resource);
				const rootLength = folder.uri.toEncodedComponents().path.length;
				if (!match || rootLength > match.rootLength) match = { dirId: folder.id, path, rootLength };
			} catch {
				// Resource belongs to a different Workspace folder.
			}
		}
		return match && { dirId: match.dirId, path: match.path };
	}

	private canSynchronizeCodeIntelligence(entry: LanguageDocumentEntry): boolean {
		// This backend overlay contract has only a relative path, unlike LSP's
		// directory-scoped documents. Never alias a multi-root file to whichever
		// directory the backend currently indexes, including after root reordering.
		const folders = this.workspace.getWorkspace().folders;
		return folders.length === 1 && folders[0]?.id === entry.dirId;
	}

	private async closeEntry(entry: LanguageDocumentEntry): Promise<void> {
		// The backend replaces overlays when their execution root is retired.
		// A path-only close is safe while that root remains in the directory set.
		const retained = this.workspace.getWorkspace().folders.some(folder => folder.id === entry.dirId);
		const closeLanguage = entry.languageSynchronized && retained ? this.api.close({ ...(entry.wireWorkspaceFolderId ? { dirId: entry.wireWorkspaceFolderId } : {}), path: entry.path }).catch(reportLanguageSynchronizationError) : undefined;
		const closeCodeIntelligence = entry.codeIntelligenceSynchronized && retained ? this.codeIntelligenceDocuments?.close(entry.path).catch(reportCodeIntelligenceSynchronizationError) : undefined;
		entry.languageSynchronized = false;
		entry.codeIntelligenceSynchronized = false;
		await Promise.all([closeLanguage, closeCodeIntelligence]);
	}
}

function reportCodeIntelligenceSynchronizationError(error: unknown): void {
	console.error('Code-intelligence document synchronization failed', error);
}

function reportDirAccessRefreshError(error: unknown): void {
	console.error('Directory access refresh for language services failed', error);
}

function isUnsupportedDiagnosticPull(error: unknown): boolean {
	return error instanceof AppServerRemoteError && UNSUPPORTED_DIAGNOSTIC_ERROR_NAMES.has(error.errorName);
}

function toDisposablePublisher(update: LanguageDiagnosticsPublisher['update'], dispose: () => void): LanguageDiagnosticsPublisher {
	return { update, dispose, [Symbol.dispose]: dispose };
}

function equalDiagnostics(left: readonly LanguageDiagnostic[], right: readonly LanguageDiagnostic[]): boolean {
	return left.length === right.length && left.every((diagnostic, index) => diagnosticKey(diagnostic) === diagnosticKey(right[index]!));
}

function deduplicateDiagnostics(diagnostics: readonly LanguageDiagnostic[]): readonly LanguageDiagnostic[] {
	const seen = new Set<string>();
	return diagnostics.filter(diagnostic => {
		const key = diagnosticKey(diagnostic);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

function diagnosticKey(diagnostic: LanguageDiagnostic): string {
	const range = diagnostic.range;
	return `${range.getStartPosition().lineNumber}:${range.getStartPosition().column}:${range.getEndPosition().lineNumber}:${range.getEndPosition().column}:${diagnostic.severity}:${diagnostic.message}:${diagnostic.source ?? ''}:${diagnostic.code ?? ''}`;
}

function projectDiagnostic(diagnostic: LanguageCodeActionDiagnosticDto, model: TextModel): readonly LanguageDiagnostic[] {
	const message = diagnostic.message.trim();
	if (!message) return [];
	const source = diagnostic.source?.trim() || undefined;
	const code = typeof diagnostic.code === 'string' ? diagnostic.code.trim() || undefined : typeof diagnostic.code === 'number' && Number.isFinite(diagnostic.code) ? diagnostic.code : undefined;
	try {
		const range = Range.fromPositions(new Position((diagnostic.range.start.lineIndex) + 1, (diagnostic.range.start.columnIndex) + 1), new Position((diagnostic.range.end.lineIndex) + 1, (diagnostic.range.end.columnIndex) + 1));
		model.offsetAt(range.getStartPosition());
		model.offsetAt(range.getEndPosition());
		return [Object.freeze({
			range,
			severity: diagnostic.severity as LanguageDiagnosticSeverity,
			message,
			...(code === undefined ? {} : { code }),
			...(source === undefined ? {} : { source }),
		})];
	} catch {
		return [];
	}
}

function projectWorkspaceDiagnostic(diagnostic: LanguageCodeActionDiagnosticDto): readonly LanguageDiagnostic[] {
	const message = diagnostic.message.trim();
	if (!message) return [];
	const source = diagnostic.source?.trim() || undefined;
	const code = typeof diagnostic.code === 'string' ? diagnostic.code.trim() || undefined : typeof diagnostic.code === 'number' && Number.isFinite(diagnostic.code) ? diagnostic.code : undefined;
	try {
		const range = Range.fromPositions(new Position((diagnostic.range.start.lineIndex) + 1, (diagnostic.range.start.columnIndex) + 1), new Position((diagnostic.range.end.lineIndex) + 1, (diagnostic.range.end.columnIndex) + 1));
		return [Object.freeze({
			range,
			severity: diagnostic.severity as LanguageDiagnosticSeverity,
			message,
			...(code === undefined ? {} : { code }),
			...(source === undefined ? {} : { source })
		})];
	} catch {
		return [];
	}
}

function reportLanguageSynchronizationError(error: unknown): void {
	console.error('App Server language document synchronization failed', error);
}
