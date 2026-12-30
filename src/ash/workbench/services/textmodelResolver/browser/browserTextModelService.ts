import type { TextModelSyntaxSession, TextModelTokenizationOptions as TokenizationTextModelPartOptions } from '../../../../editor/common/tokenizationTextModelPart.js';
import type { ILanguageConfigurationService } from '../../../../editor/common/languages/languageConfigurationRegistry.js';
import { CancellationTokenSource, throwIfCancelled } from '../../../../base/common/cancellation.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { type URI } from '../../../../base/common/uri.js';
import { Schemas } from '../../../../base/common/network.js';
import { basename } from '../../../../base/common/resources.js';
import { runWhenWindowIdle } from '../../../../base/browser/dom.js';
import { TextModelConflictError, TextModelSaveCompletionError, type TextModelInput, type TextModelReference, type TextModelAcquireOptions, type IFileTextModelService, type ITextModelSaveCompletionParticipant, type TextModelSaveCompletion } from '../common/textModelResourceService.js';
import { TextResourceConflictError, type TextResourceContent, type TextResourceResolveRequest, type ITextResourceStore } from '../common/textResourceStore.js';
import { ModelService } from '../../../../editor/common/services/modelService.js';
import { createPieceTreeTextBuffer } from '../../../../editor/common/model/pieceTreeTextBuffer/pieceTreeTextBufferBuilder.js';
import { EndOfLineSequence, EndOfLinePreference, type TextBufferSnapshot } from '../../../../editor/common/model.js';
import { Range } from '../../../../editor/common/core/range.js';
import type { TextModelChange } from '../../../../editor/common/core/textChange.js';
import { TextModel, type TextModelMaintenanceOptions } from '../../../../editor/common/model/textModel.js';
import { EditSources } from '../../../../editor/common/textModelEditSource.js';
import { RetainedModelUndoRedoHistory } from '../common/retainedModelUndoRedoHistory.js';
import { type IAshLanguageService } from '../../../../editor/common/languages/language.js';
import { type ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { type SyntaxServiceOptions } from '../../../../editor/common/languages.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { SaveReason, type ISaveOptions } from '../../../common/editor.js';
import type { ITextModelSaveParticipant } from '../common/textModelResourceService.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { EncodingMode, type IEncodingSupport } from '../../textfile/common/textfiles.js';
import { assertEncoding } from '../../textfile/common/encoding.js';
import { localize } from '../../../../nls.js';
import { FileWorkingCopyManager } from '../../workingCopy/common/fileWorkingCopyManager.js';
import { StoredFileWorkingCopyManager } from '../../workingCopy/common/storedFileWorkingCopyManager.js';
import { FileNotFoundError } from '../../../../platform/files/common/files.js';

// A saved model version shares immutable pieces. Reloads may already supply normalized text.
type SavedText = string | TextBufferSnapshot;

function sameTextRange(left: string | Pick<TextBufferSnapshot, 'getTextBetweenOffsets'>, right: SavedText, start: number, end: number): boolean {
	if (left === right) return true;
	for (let from = start; from < end; from += 65_536) {
		const to = Math.min(from + 65_536, end);
		const a = typeof left === 'string' ? left.slice(from, to) : left.getTextBetweenOffsets(from, to);
		const b = typeof right === 'string' ? right.slice(from, to) : right.getTextBetweenOffsets(from, to);
		if (a !== b) return false;
	}
	return true;
}

function sameSavedText(left: SavedText, right: SavedText): boolean {
	return left.length === right.length && sameTextRange(left, right, 0, left.length);
}

interface TextModelEntry {
	readonly isSnapshot: boolean;
	readonly identityLifetime: IDisposable;
	readonly resource: URI;
	readonly model: TextModel;
	readonly dirtyEmitter: Emitter<void>;
	readonly externalChangeEmitter: Emitter<void>;
	readonly modelChangeListener: IDisposable;
	readonly languageChangeListener: IDisposable;
	savedText: SavedText;
	comparison: SavedTextComparison;
	revision: string | undefined;
	encoding: TextResourceContent['encoding'];
	savedEncoding: TextResourceContent['encoding'];
	updatingFile: boolean;
	completingSave: boolean;
	dirty: boolean;
	notifiedDirty: boolean;
	hasExternalChange: boolean;
	disposed: boolean;
	saveQueue: Promise<void>;
	orphaned: boolean;
	languageFeatureReferences: number;
}

/** UTF-16 prefix and suffix known to match the saved text at this model version. */
interface SavedTextComparison {
	readonly baseline: SavedText;
	readonly version: number;
	readonly eol: string;
	readonly length: number;
	readonly prefix: number;
	readonly suffix: number;
}


interface TextModelResolution {
	readonly request: TextResourceResolveRequest;
	readonly controller: AbortController;
	readonly promise: Promise<TextResourceContent>;
	waiters: number;
	settled: boolean;
}

interface SaveRecoveryState {
	readonly identityLifetime: IDisposable;
	readonly resource: URI;
	pending: number;
	latest: Promise<void> | undefined;
	unresolved: boolean;
	error: unknown;
}

async function loadTextKernel() {
	const bindings = await import('../../../../../../.build/text/web/ash_text.js');
	await bindings.default();
	return () => new bindings.Store();
}

let kernel: Promise<Awaited<ReturnType<typeof loadTextKernel>> | undefined> | undefined;

function acquireTextKernel() {
	// Share one warning and fallback across concurrent opens. A later open
	// can retry after a transient Wasm fetch or initialization failure.
	return kernel ??= loadTextKernel().catch(error => {
		kernel = undefined;
		console.warn('Rust text buffer unavailable, using TypeScript', error);
		return undefined;
	});
}

export interface BrowserTextModelServiceOptions {
	readonly useRustTextBuffer?: () => boolean;
	readonly createSyntaxTokenBackend?: TokenizationTextModelPartOptions['createSyntaxTokenBackend'];
	readonly createSyntaxSession?: (model: TextModel, snapshot: boolean) => TextModelSyntaxSession | undefined;
	readonly onDidChangeSyntaxBackend?: Event<void>;
	/** Browser-owned maintenance policy applied to newly acquired text models. */
	readonly maintenance?: TextModelMaintenanceOptions;
	readonly languageService?: IAshLanguageService;
	readonly languageConfigurationService?: ILanguageConfigurationService;
	readonly languageFeaturesService?: ILanguageFeaturesService;
	readonly syntaxService?: SyntaxServiceOptions;
	readonly onDidChangeLanguageSupport?: Event<void>;
}

/** Shares text models by provider-aware resource identity while references are open. */
export class BrowserTextModelService extends Disposable implements IFileTextModelService {
	declare readonly _serviceBrand: undefined;
	private readonly stored: StoredFileWorkingCopyManager<TextModelEntry>;
	private readonly untitled = new FileWorkingCopyManager<TextModelEntry>(
		(left, right) => this.uriIdentity.extUri.isEqual(left, right),
		entry => this.disposeEntry(entry),
	);
	private readonly resolutions = new Map<string, Set<TextModelResolution>>();
	// Failed recovery outlives forced pane disposal; retrying the same URI owns its resolution.
	private readonly saveRecovery = new Map<string, SaveRecoveryState>();
	private readonly saveParticipants = new Set<ITextModelSaveParticipant>();
	private readonly saveCompletionParticipants = new Set<ITextModelSaveCompletionParticipant>();
	private readonly undoRedoParticipant = this._register(new RetainedModelUndoRedoHistory({}, resource => this.uriIdentity.extUri.getComparisonKey(resource), resource => this.uriIdentity.retainUri(resource)));
	private readonly modelAdded = this._register(new Emitter<TextModel>());
	private readonly modelRemoved = this._register(new Emitter<TextModel>());
	private readonly modelLanguageChanged = this._register(new Emitter<{ readonly model: TextModel; readonly oldLanguageId: string; }>());
	private readonly languageFeaturesRequested = this._register(new Emitter<TextModel>());
	private readonly encodingChanged = this._register(new Emitter<URI>());
	public readonly onDidChangeEncoding = this.encodingChanged.event;
	public readonly onModelAdded = this.modelAdded.event;
	public readonly onModelRemoved = this.modelRemoved.event;
	public readonly onModelLanguageChanged = this.modelLanguageChanged.event;
	public readonly onDidRequestLanguageFeatures = this.languageFeaturesRequested.event;

	public getModel(resource: URI): TextModel | null { return this.manager(resource).get(resource)?.model ?? null; }
	public getModels(): readonly TextModel[] { return [...this.stored.values(), ...this.untitled.values()].map(entry => entry.model); }
	public getModelsRequestingLanguageFeatures(): readonly TextModel[] {
		return [...this.stored.values(), ...this.untitled.values()].filter(entry => entry.languageFeatureReferences > 0).map(entry => entry.model);
	}

	public getEncodingSupport(resource: URI): IEncodingSupport | undefined {
		const entry = this.manager(resource).get(resource);
		if (!entry || entry.encoding === undefined || (resource.scheme !== Schemas.file && resource.scheme !== Schemas.untitled && entry.revision === undefined)) return undefined;
		return {
			getEncoding: () => entry.encoding,
			setEncoding: (encoding, mode) => this.setEncoding(entry, encoding, mode),
		};
	}

	private async setEncoding(entry: TextModelEntry, encoding: string, mode: EncodingMode): Promise<void> {
		this.ensureEntryAlive(entry);
		assertEncoding(encoding);
		if (mode === EncodingMode.Encode) {
			if (entry.encoding !== encoding) {
				entry.encoding = encoding;
				this.encodingChanged.fire(entry.resource);
				this.refreshDirty(entry);
			}
			if (entry.resource.scheme !== Schemas.untitled) await this.save(entry, new AbortController().signal);
			return;
		}
		if (entry.dirty) throw new Error(localize('files.encodingDirty', 'Save or revert your changes before reopening with an encoding.'));
		const lifetime = this.reference(entry);
		const operation = entry.saveQueue.then(async () => {
			this.ensureEntryAlive(entry);
			if (entry.dirty) throw new Error(localize('files.encodingDirty', 'Save or revert your changes before reopening with an encoding.'));
			const version = entry.model.version;
			const previousEncoding = entry.encoding;
			const content = await this.resourceStore.resolve({ resource: entry.resource, encoding }, new AbortController().signal);
			this.ensureEntryAlive(entry);
			if (entry.dirty || entry.model.version !== version || entry.encoding !== previousEncoding) throw new Error(localize('files.encodingChangedDuringRead', 'The document changed while reopening. Your changes were preserved.'));
			entry.orphaned = false;
			this.applyFileContent(entry, content, 'revert');
			this.setExternalChange(entry, false);
		});
		entry.saveQueue = operation.catch(() => undefined);
		try { await operation; } finally { lifetime.dispose(); }
	}

	public hasPendingSaveRecovery(resource?: URI): boolean {
		const states = resource ? this.findSaveRecoveries(resource).map(([, state]) => state) : this.saveRecovery.values();
		for (const state of states) if (state && (state.pending > 0 || state.unresolved)) return true;
		return false;
	}

	public async waitForSaveRecovery(resource?: URI): Promise<void> {
		if (resource) {
			await Promise.all(this.findSaveRecoveries(resource).map(([key]) => this.waitForResourceSaveRecovery(key)));
			return;
		}
		while (this.saveRecovery.size > 0) {
			await Promise.all([...this.saveRecovery.keys()].map(key => this.waitForResourceSaveRecovery(key)));
		}
	}

	private async waitForResourceSaveRecovery(key: string): Promise<void> {
		let state: SaveRecoveryState | undefined;
		while ((state = this.saveRecovery.get(key))?.pending) {
			// Join the real result. The ordering queue deliberately consumes failures and is not evidence of recovery.
			try { await state.latest; } catch { /* The retained acknowledgement/error below decides whether leaving is safe. */ }
		}
		if (state?.unresolved) throw state.error;
	}

	public addSaveParticipant(participant: ITextModelSaveParticipant): IDisposable {
		this.assertNotDisposed();
		this.saveParticipants.add(participant);
		return toDisposable(() => this.saveParticipants.delete(participant));
	}

	public addSaveCompletionParticipant(participant: ITextModelSaveCompletionParticipant): IDisposable {
		this.assertNotDisposed();
		this.saveCompletionParticipants.add(participant);
		return toDisposable(() => this.saveCompletionParticipants.delete(participant));
	}

	constructor(private readonly resourceStore: ITextResourceStore, private readonly options: BrowserTextModelServiceOptions, @IUriIdentityService private readonly uriIdentity: IUriIdentityService) {
		super();
		if (options.maintenance && typeof options.maintenance.schedule !== 'function') {
			throw new TypeError('Text model maintenance requires a scheduler');
		}
		if (!resourceStore || typeof resourceStore.resolve !== 'function' || typeof resourceStore.save !== 'function' || typeof resourceStore.onDidChange !== 'function') {
			throw new TypeError('Text model service requires a text resource store');
		}
		// Overlap the optional module fetch with Workbench startup. File opens
		// still check the live setting and share the same initialization.
		if (options.useRustTextBuffer?.()) void acquireTextKernel();
		this.stored = new StoredFileWorkingCopyManager(
			this.uriIdentity.extUri, resourceStore.onDidChange, entry => this.disposeEntry(entry),
			(entry, signal, reconcile) => this.readRefresh(entry, signal, reconcile), !!resourceStore.isPresent,
		);
	}

	async acquire(input: TextModelInput, signal: AbortSignal, options?: TextModelAcquireOptions): Promise<TextModelReference> {
		this.ensureAlive();
		validateInput(input);
		throwIfCancelled(signal, 'Text model acquisition was cancelled');
		using identityLifetime = this.uriIdentity.retainUri(input.resource);
		// Editor inputs can expose bootstrap content and language through prototype getters.
		// Canonicalize the resource without flattening away that input metadata.
		const resource = await this.uriIdentity.resolveCanonicalUri(input.resource, signal);
		throwIfCancelled(signal, 'Text model acquisition was cancelled');
		this.ensureAlive();
		const current = this.manager(resource).get(resource);
		if (current) return this.acquireReference(current, signal, options);

		// File I/O and Wasm initialization are independent. Attach the fallback
		// immediately so a failed or cancelled read cannot orphan a rejection.
		const loadingKernel = this.options.useRustTextBuffer?.() ? acquireTextKernel() : undefined;
		const content = await this.resolveContent({
			resource,
			languageId: input.languageId ?? this.options.languageService?.guessLanguageIdByFilepathOrFirstLine(resource) ?? undefined,
			...(input.initialText === undefined ? {} : { bootstrapText: input.initialText }),
			...(input.readFile === undefined ? {} : { readFile: input.readFile }),
			...(input.encoding === undefined ? {} : { encoding: input.encoding }),
		}, signal);
		const textKernel = loadingKernel && await loadingKernel;
		throwIfCancelled(signal, 'Text model acquisition was cancelled');
		this.ensureAlive();
		const concurrent = this.manager(resource).get(resource);
		if (concurrent) {
			// A concurrent editor load may have used a broader authority. Do not replace
			// this operation's checked content with that newly published model.
			if (input.readFile) throw new TextModelConflictError(resource);
			return this.acquireReference(concurrent, signal, options);
		}
		const languageSelection = this.options.languageService
			? input.languageId !== undefined
				? this.options.languageService.createById(input.languageId)
				: input.contentType !== undefined
					? this.options.languageService.createByMimeType(input.contentType)
					: this.options.languageService.createByFilepathOrFirstLine(resource, firstLine(content.text))
			: undefined;
		const snapshot = input.readOnly === true && input.initialText !== undefined;
		const createSyntaxSession = this.options.createSyntaxSession;
		const model = new TextModel(modelText(content), {
			...(textKernel ? { textKernel } : {}),
			resource,
			languageConfigurationService: this.options.languageConfigurationService,
			languageId: languageSelection?.languageId ?? input.languageId,
			maintenance: this.options.maintenance,
			...(this.options.languageService && this.options.languageFeaturesService ? {
				tokenization: {
					createSyntaxTokenBackend: this.options.createSyntaxTokenBackend,
					createSyntaxSession: createSyntaxSession && (model => createSyntaxSession(model, snapshot)),
					onDidChangeSyntaxBackend: this.options.onDidChangeSyntaxBackend,
					languageIdCodec: this.options.languageService.languageIdCodec,
					syntaxProviderRegistry: this.options.languageFeaturesService.syntaxProvider,
					documentSemanticTokensProvider: this.options.languageFeaturesService.documentSemanticTokensProvider,
					...(this.options.syntaxService ? { syntaxService: this.options.syntaxService } : {}),
					...(this.options.onDidChangeLanguageSupport ? { onDidChangeLanguageSupport: this.options.onDidChangeLanguageSupport } : {}),
				},
			} : {}),
		});
		if (languageSelection) model.setLanguage(languageSelection);
		this.undoRedoParticipant.restore(resource, model);
		const dirtyEmitter = new Emitter<void>();
		const externalChangeEmitter = new Emitter<void>();
		const untitled = resource.scheme === Schemas.untitled;
		const isBaselineChange = untitled ? input.isUntitledBaselineChange : undefined;
		const startsDirty = untitled && !isBaselineChange && model.length > 0;
		const savedText = untitled && !isBaselineChange ? '' : model.getTextBuffer().createSnapshot();
		const entry: TextModelEntry = {
			isSnapshot: input.initialText !== undefined && input.readOnly === true,
			identityLifetime: this.uriIdentity.retainUri(resource),
			resource,
			model,
			dirtyEmitter,
			externalChangeEmitter,
			modelChangeListener: model.onDidChangeContent(change => {
				if (!entry.updatingFile) {
					this.stored.cancelRefresh(entry);
					if (isBaselineChange?.(change, entry.dirty)) {
						entry.savedText = model.getTextBuffer().createSnapshot();
						this.refreshDirty(entry);
					} else {
						this.refreshDirty(entry, change);
					}
				}
			}),
			languageChangeListener: model.onDidChangeLanguage(event => {
				this.modelLanguageChanged.fire({ model, oldLanguageId: event.oldLanguage });
				if (entry.languageFeatureReferences > 0) this.languageFeaturesRequested.fire(model);
			}),
			savedText,
			comparison: { baseline: savedText, version: model.version, eol: model.getEOL(), length: model.length, prefix: startsDirty ? 0 : model.length, suffix: startsDirty ? 0 : model.length },
			revision: content.revision,
			encoding: content.encoding,
			savedEncoding: content.encoding,
			updatingFile: false,
			completingSave: false,
			dirty: startsDirty,
			notifiedDirty: startsDirty,
			hasExternalChange: false,
			disposed: false,
			saveQueue: Promise.resolve(),
			orphaned: false,
			languageFeatureReferences: 0,
		};
		this.manager(resource).add(entry);
		this.modelAdded.fire(model);
		return this.acquireReference(entry, signal, options);
	}

	protected override disposeCore(): void {
		for (const operations of this.resolutions.values()) {
			for (const operation of operations) operation.controller.abort();
		}
		this.resolutions.clear();
		this.saveParticipants.clear();
		this.saveCompletionParticipants.clear();
		for (const recovery of this.saveRecovery.values()) recovery.identityLifetime.dispose();
		this.saveRecovery.clear();
		this.stored.dispose();
		this.untitled.dispose();
		super.disposeCore();
	}

	private async acquireReference(entry: TextModelEntry, signal: AbortSignal, options?: TextModelAcquireOptions): Promise<TextModelReference> {
		const reference = this.reference(entry, options?.activateLanguageFeatures !== false);
		try {
			// Ordinary callers receive lexical support before the viewport. Hidden
			// panes can overlap their construction and retain this gate at publication.
			using syntax = CancellationTokenSource.fromAbortSignal(signal);
			if (options?.waitForSyntax !== false) await entry.model.tokenization.whenReady(syntax.token);
			throwIfCancelled(signal, 'Text model acquisition was cancelled');
			return reference;
		} catch (error) {
			reference.dispose();
			throw error;
		}
	}

	private reference(entry: TextModelEntry, activateLanguageFeatures = false): TextModelReference {
		const lifetime = this.manager(entry.resource).acquire(entry);
		if (activateLanguageFeatures) {
			entry.languageFeatureReferences += 1;
			if (entry.languageFeatureReferences === 1) this.languageFeaturesRequested.fire(entry.model);
		}
		let released = false;
		const dispose = (): void => {
			if (released) return;
			released = true;
			if (activateLanguageFeatures) entry.languageFeatureReferences -= 1;
			lifetime.dispose();
		};
		return Object.freeze({
			resource: entry.resource,
			model: entry.model,
			get isDirty(): boolean {
				return entry.dirty;
			},
			onDidChangeDirty: entry.dirtyEmitter.event,
			get hasExternalChange(): boolean {
				return entry.hasExternalChange;
			},
			onDidChangeExternalChange: entry.externalChangeEmitter.event,
			save: (signal: AbortSignal, options?: ISaveOptions) => this.save(entry, signal, options),
			saveAs: (resource: URI, signal: AbortSignal) => this.saveAs(entry, resource, signal, activateLanguageFeatures),
			revert: (signal: AbortSignal) => this.revert(entry, signal),
			dispose,
			[Symbol.dispose]: dispose,
		});
	}

	private async saveAs(entry: TextModelEntry, resource: URI, signal: AbortSignal, activateLanguageFeatures: boolean): Promise<void> {
		this.ensureEntryAlive(entry);
		if (this.uriIdentity.extUri.isEqual(resource, entry.resource)) return this.save(entry, signal);
		const snapshot = entry.model.getTextBuffer().createSnapshot();
		const text = entry.model.getText();
		const baseline = entry.savedText;
		const languageId = entry.model.getLanguageId();
		const encoding = entry.encoding;
		// Save As runs against the destination so providers receive its URI and inferred language.
		using target = await this.acquire({ resource, initialText: text, ...(languageId === 'plaintext' ? {} : { languageId }) }, signal, { activateLanguageFeatures });
		if (target.model === entry.model) return target.save(signal);
		// Check the resolved, shared model after acquisition so edits made while it was loading are protected.
		if (target.isDirty) {
			throw new Error(localize('files.saveAsDirtyTarget', "Cannot save as '{0}' because it has unsaved changes. Choose a different destination to keep both files.", basename(target.resource)));
		}
		const targetEntry = this.manager(target.resource).get(target.resource);
		const shouldCarryEncoding = targetEntry && encoding !== undefined;
		if (shouldCarryEncoding) targetEntry.encoding = encoding;
		target.model.applyOperations([{ range: target.model.getFullModelRange(), text }]);
		if (shouldCarryEncoding) {
			this.encodingChanged.fire(targetEntry.resource);
			this.refreshDirty(targetEntry);
		}
		await target.save(signal);
		if (!entry.disposed && entry.resource.scheme === Schemas.untitled && !target.isDirty && sameSavedText(entry.savedText, baseline)) {
			// Only the captured draft was saved. A generated baseline may have advanced during the write.
			entry.savedText = snapshot;
			entry.savedEncoding = encoding;
			this.refreshDirty(entry);
		}
	}

	private save(entry: TextModelEntry, signal: AbortSignal, options: ISaveOptions = {}): Promise<void> {
		this.ensureEntryAlive(entry);
		throwIfCancelled(signal, 'Text model save was cancelled');
		// A queued save owns the model until its participants and write finish, even if the pane closes.
		const key = entry.resource.toString();
		const exactRecovery = this.saveRecovery.get(key);
		const recoveries: [string, SaveRecoveryState][] = exactRecovery ? [[key, exactRecovery]] : this.findSaveRecoveries(entry.resource);
		if (recoveries.length > 1) throw new Error(localize('files.ambiguousSaveRecovery', 'Cannot save {0} because its file system identity matches multiple pending recovery records.', entry.resource.toString()));
		const existingRecovery = recoveries[0];
		const recoveryKey = existingRecovery?.[0] ?? key;
		let recovery = existingRecovery?.[1];
		if (!recovery) {
			recovery = { identityLifetime: this.uriIdentity.retainUri(entry.resource), resource: entry.resource, pending: 0, latest: undefined, unresolved: false, error: undefined };
			this.saveRecovery.set(recoveryKey, recovery);
		}
		const state = recovery;
		const lifetime = this.reference(entry);
		state.pending++;
		let savedSnapshot = entry.model.getTextBuffer().createSnapshot();
		let savedText = entry.model.getText();
		const encoding = entry.encoding;
		const save = entry.saveQueue.then(async () => {
			const retry = state.unresolved;
			const acknowledgements = new Map<ITextModelSaveCompletionParticipant, number | undefined>();
			entry.completingSave = this.saveCompletionParticipants.size > 0;
			try {
				if (!options.skipSaveParticipants && this.saveParticipants.size > 0) {
					this.ensureEntryAlive(entry);
					// A save must not join cleanup edits with the user's preceding input.
					entry.model.pushStackElement();
					try {
						for (const participant of this.saveParticipants) {
							throwIfCancelled(signal, 'Text model save was cancelled');
							await raceCancellationError(participant.participate(entry.model, options.reason ?? SaveReason.EXPLICIT, signal), signal);
						}
					} finally {
						if (!entry.model.isDisposed()) entry.model.pushStackElement();
					}
					// Participant edits belong to this save, not a later dirty snapshot.
					this.ensureEntryAlive(entry);
					savedSnapshot = entry.model.getTextBuffer().createSnapshot();
					savedText = entry.model.getText();
				}
				throwIfCancelled(signal, 'Text model save was cancelled');
				const completions: TextModelSaveCompletion[] = [];
				for (const participant of this.saveCompletionParticipants) {
					acknowledgements.set(participant, undefined);
					// Await checkpoint settlement even on cancellation: the queue still owns its model.
					const complete = await participant.prepare(entry.model, signal, {
						retry,
						acknowledge: version => acknowledgements.set(participant, version),
					});
					if (complete) completions.push(complete);
					else acknowledgements.delete(participant);
					this.ensureEntryAlive(entry);
					throwIfCancelled(signal, 'Text model save was cancelled');
				}
				let saved;
				try {
					saved = await this.resourceStore.save({
						...(options.writeElevated ? { writeElevated: true } : {}),
						...(options.unlock ? { unlock: true } : {}),
						resource: entry.resource,
						text: savedText,
						...(encoding === undefined ? {} : { encoding }),
						...(entry.revision === undefined ? {} : { expectedRevision: entry.revision }),
					}, signal);
				} catch (error) {
					if (error instanceof FileNotFoundError) this.setOrphaned(entry, true);
					if (error instanceof TextResourceConflictError) {
						this.setExternalChange(entry, true);
						throw new TextModelConflictError(entry.resource);
					}
					throw error;
				}
				if (entry.disposed) return;
				entry.savedText = savedSnapshot;
				entry.savedEncoding = encoding;
				entry.revision = saved.revision;
				entry.orphaned = false;
				this.setExternalChange(entry, false);
				this.refreshDirty(entry);
				try {
					// Cancellation after publication cannot leave recovery bookkeeping behind.
					for (const complete of completions) await complete(savedText);
					if (!retry || completions.length > 0) {
						state.unresolved = false;
						state.error = undefined;
					}
				} catch (error) {
					throw new TextModelSaveCompletionError(entry.resource, error);
				}
			} catch (error) {
				if (acknowledgements.size > 0) {
					state.unresolved = [...acknowledgements.values()].some(version => version !== entry.model.version);
					state.error = state.unresolved ? error : undefined;
				}
				throw error;
			} finally {
				state.pending--;
				if (state.pending === 0 && !state.unresolved) {
					this.saveRecovery.delete(recoveryKey);
					state.identityLifetime.dispose();
				}
				entry.completingSave = false;
				if (!entry.disposed) this.refreshDirty(entry);
			}
		});
		state.latest = save;
		entry.saveQueue = save.catch(() => undefined);
		return save.finally(() => lifetime.dispose());
	}

	private async revert(entry: TextModelEntry, signal: AbortSignal): Promise<void> {
		this.ensureEntryAlive(entry);
		throwIfCancelled(signal, 'Text model revert was cancelled');
		await entry.saveQueue;
		this.ensureEntryAlive(entry);
		const untitled = entry.resource.scheme === Schemas.untitled;
		const version = entry.model.version;
		const encoding = entry.encoding;
		let orphaned = false;
		let content: TextResourceContent | undefined;
		if (!untitled) {
			try {
				content = await this.resourceStore.resolve({ resource: entry.resource, ...(entry.savedEncoding === undefined ? {} : { encoding: entry.savedEncoding }) }, signal);
			} catch (error) {
				if (!(error instanceof FileNotFoundError)) throw error;
				orphaned = true;
			}
		}
		throwIfCancelled(signal, 'Text model revert was cancelled');
		this.ensureEntryAlive(entry);
		if (entry.model.version !== version || entry.encoding !== encoding) throw new Error(localize('files.encodingChangedDuringRead', 'The document changed while reopening. Your changes were preserved.'));
		entry.orphaned = orphaned;
		// An orphan can still discard edits without trying to recreate the file or losing its original revision guard.
		this.applyFileContent(entry, content ?? {
			resource: entry.resource,
			text: typeof entry.savedText === 'string' ? entry.savedText : entry.savedText.getText(),
			revision: entry.revision,
			...(entry.savedEncoding === undefined ? {} : { encoding: entry.savedEncoding }),
		}, 'revert');
		this.setExternalChange(entry, orphaned);
	}

	private refreshDirty(entry: TextModelEntry, change?: TextModelChange): void {
		const { model, savedText, comparison } = entry;
		const length = model.length;
		const version = model.version;
		const eol = model.getEOL();
		let prefix = 0;
		let suffix = 0;
		// A different baseline, an EOL conversion, or a missed/reentrant edit
		// requires comparing the complete content the next time lengths match.
		if (change?.version === version && version === comparison.version + 1 && eol === comparison.eol && savedText === comparison.baseline) {
			prefix = comparison.prefix;
			suffix = comparison.suffix;
			for (const edit of change.changes) {
				prefix = Math.min(prefix, edit.rangeOffset);
				suffix = Math.min(suffix, comparison.length - edit.rangeOffset - edit.rangeLength);
			}
		}
		const end = length - suffix;
		const buffer = model.getTextBuffer();
		const sameText = length === savedText.length && (prefix >= end || sameTextRange(buffer, savedText, prefix, end));
		// A reload supplies normalized text. Once verified, subsequent edits can
		// compare against a snapshot in the current model's storage as well.
		if (sameText && typeof savedText === 'string' && length > 0) entry.savedText = buffer.createSnapshot();
		entry.comparison = { baseline: entry.savedText, version, eol, length, prefix: sameText ? length : prefix, suffix: sameText ? length : suffix };
		const dirty = !sameText || entry.encoding !== entry.savedEncoding;
		const changed = entry.dirty !== dirty;
		entry.dirty = dirty;
		if (!dirty && !entry.orphaned) {
			this.setExternalChange(entry, false);
		}
		// Getters stay faithful to the file. Defer only the clean notification during recovery.
		if (!dirty && entry.completingSave) return;
		if (!changed && entry.notifiedDirty === dirty) return;
		entry.notifiedDirty = dirty;
		entry.dirtyEmitter.fire();
	}

	private manager(resource: URI): FileWorkingCopyManager<TextModelEntry> {
		return resource.scheme === Schemas.untitled ? this.untitled : this.stored;
	}

	/** Revalidates persisted files after focus returns. Untitled drafts have no provider to read. */
	async refresh(resource: URI, reconcile = false): Promise<void> {
		this.ensureAlive();
		if (resource.scheme === Schemas.untitled) return;
		const entry = this.stored.get(resource);
		if (entry) await this.stored.refresh(entry, false, reconcile);
	}

	private async readRefresh(entry: TextModelEntry, signal: AbortSignal, reconcile: boolean): Promise<void> {
		// Snapshot models belong to their content provider, not the filesystem watcher.
		// Background reads must not advance the persisted baseline of local edits.
		if (entry.disposed || entry.isSnapshot) return;
		// A save can acknowledge a new revision without changing the text model version.
		const observedSaveQueue = entry.saveQueue;
		await observedSaveQueue;
		throwIfCancelled(signal);
		if (entry.disposed || entry.saveQueue !== observedSaveQueue) return;
		if (entry.dirty && !reconcile) {
			const present = await this.resourceStore.isPresent?.(entry.resource, signal);
			throwIfCancelled(signal);
			if (entry.disposed || entry.saveQueue !== observedSaveQueue) return;
			if (!entry.orphaned || !present) {
				if (present !== undefined) this.setOrphaned(entry, !present);
				return;
			}
		}
		const observedVersion = entry.model.version;
		const content = await this.resourceStore.resolve({ resource: entry.resource, ...(entry.savedEncoding === undefined ? {} : { encoding: entry.savedEncoding }) }, signal).catch(error => {
			if (!(error instanceof FileNotFoundError)) throw error;
			return undefined;
		});
		throwIfCancelled(signal);
		if (entry.disposed || entry.model.version !== observedVersion || entry.saveQueue !== observedSaveQueue) return;
		this.setOrphaned(entry, !content);
		if (!content) return;
		if (content.revision !== undefined && content.revision === entry.revision) {
			this.setExternalChange(entry, false);
			return;
		}
		const buffer = createPieceTreeTextBuffer(modelText(content), entry.model.getOptions().defaultEOL);
		let text: string;
		try {
			const lastLine = buffer.getLineCount();
			text = buffer.getValueInRange(new Range(1, 1, lastLine, buffer.getLineLength(lastLine) + 1), EndOfLinePreference.TextDefined);
		} finally {
			buffer.dispose();
		}
		// Compare with the persisted baseline, not local edits or raw mixed-EOL bytes.
		if (sameSavedText(text, entry.savedText) && content.encoding === entry.savedEncoding) {
			entry.revision = content.revision;
			this.setExternalChange(entry, false);
			return;
		}
		if (entry.dirty) {
			this.setExternalChange(entry, true);
			return;
		}
		this.applyFileContent(entry, content, 'reload');
		this.setExternalChange(entry, false);
	}

	private applyFileContent(entry: TextModelEntry, content: TextResourceContent, mode: 'reload' | 'revert'): void {
		const buffer = createPieceTreeTextBuffer(modelText(content), entry.model.getOptions().defaultEOL);
		try {
			const lastLine = buffer.getLineCount();
			entry.savedText = buffer.getValueInRange(new Range(1, 1, lastLine, buffer.getLineLength(lastLine) + 1), EndOfLinePreference.TextDefined);
			entry.revision = content.revision;
			entry.encoding = content.encoding;
			entry.savedEncoding = content.encoding;
			// File reloads publish one dirty transition after text and EOL are both updated.
			entry.updatingFile = true;
			if (mode === 'revert') {
				entry.model.reset(modelText(content));
			} else {
				const edits = ModelService._computeEdits(entry.model, buffer);
				entry.model.pushStackElement();
				entry.model.pushEditOperations(null, edits, () => null, undefined, EditSources.reloadFromDisk());
				entry.model.pushEOL(buffer.getEOL() === '\r\n' ? EndOfLineSequence.CRLF : EndOfLineSequence.LF);
				entry.model.pushStackElement();
			}
		} finally {
			entry.updatingFile = false;
			buffer.dispose();
		}
		this.encodingChanged.fire(entry.resource);
		this.refreshDirty(entry);
	}

	private setOrphaned(entry: TextModelEntry, value: boolean): void {
		entry.orphaned = value;
		if (value || !entry.dirty) this.setExternalChange(entry, value);
	}

	private setExternalChange(entry: TextModelEntry, value: boolean): void {
		if (entry.hasExternalChange === value) return;
		entry.hasExternalChange = value;
		entry.externalChangeEmitter.fire();
	}

	private disposeEntry(entry: TextModelEntry): void {
		entry.disposed = true;
		this.stored.cancelRefresh(entry);
		this.undoRedoParticipant.remember(entry.resource, entry.model);
		entry.identityLifetime.dispose();
		entry.modelChangeListener.dispose();
		entry.languageChangeListener.dispose();
		entry.dirtyEmitter.dispose();
		entry.externalChangeEmitter.dispose();
		// Removal observers need the final snapshot after the registry drops its
		// identity, while the model can still answer version/text requests.
		this.modelRemoved.fire(entry.model);
		entry.model.dispose();
		// A disposed file reference can still be reachable after its editor closes.
		entry.savedText = '';
		entry.comparison = { ...entry.comparison, baseline: '' };
	}

	private async resolveContent(request: TextResourceResolveRequest, signal: AbortSignal): Promise<TextResourceContent> {
		// A caller-specific read can carry a narrower authorization scope. It must
		// perform its own check and cannot join another caller's file operation.
		if (request.readFile) return this.resourceStore.resolve(request, signal);
		const key = request.resource.toString();
		const operations = this.resolutions.get(key) ?? new Set<TextModelResolution>();
		let operation = [...operations].find(value => !value.controller.signal.aborted
			&& value.request.bootstrapText === request.bootstrapText
			&& value.request.languageId === request.languageId && value.request.encoding === request.encoding);
		if (!operation) {
			const controller = new AbortController();
			operation = {
				request, controller, waiters: 0, settled: false,
				promise: Promise.resolve().then(() => this.resourceStore.resolve(request, controller.signal)),
			};
			operations.add(operation);
			this.resolutions.set(key, operations);
			const current = operation;
			const settle = () => {
				current.settled = true;
				operations.delete(current);
				if (operations.size === 0 && this.resolutions.get(key) === operations) this.resolutions.delete(key);
			};
			void current.promise.then(settle, settle);
		}
		operation.waiters++;
		try {
			return await raceCancellationError(operation.promise, signal);
		} finally {
			operation.waiters--;
			if (operation.waiters === 0 && !operation.settled) operation.controller.abort();
		}
	}

	private ensureEntryAlive(entry: TextModelEntry): void {
		if (entry.disposed) throw new ReferenceError('Text model reference is already disposed');
	}

	private findSaveRecoveries(resource: URI): [string, SaveRecoveryState][] {
		return [...this.saveRecovery].filter(([, state]) => this.uriIdentity.extUri.isEqual(resource, state.resource));
	}

	private ensureAlive(): void {
		if (this.isDisposed) throw new ReferenceError('BrowserTextModelService is already disposed');
	}
}

function firstLine(text: string): string {
	const lineBreak = text.search(/[\r\n]/u);
	return lineBreak < 0 ? text : text.slice(0, lineBreak);
}

/** Returns a browser model service with the renderer's idle maintenance policy. */
export function createBrowserTextModelService(resourceStore: ITextResourceStore, instantiationService: IInstantiationService, options: BrowserTextModelServiceOptions = {}): BrowserTextModelService {
	return instantiationService.createInstance(BrowserTextModelService, resourceStore, {
		...options,
		maintenance: {
			schedule: callback => runWhenWindowIdle(
				window,
				() => callback(),
				250,
			),
		},
	} satisfies BrowserTextModelServiceOptions);
}

const modelServices = new WeakMap<ITextResourceStore, BrowserTextModelService>();

/** Shares model ownership for every pane backed by one resource store. */
export function getBrowserTextModelService(resourceStore: ITextResourceStore, instantiationService: IInstantiationService, options: BrowserTextModelServiceOptions = {}): BrowserTextModelService {
	const existing = modelServices.get(resourceStore);
	if (existing) return existing;
	const service = createBrowserTextModelService(resourceStore, instantiationService, options);
	modelServices.set(resourceStore, service);
	return service;
}

function validateInput(input: TextModelInput): void {
	if (!input || typeof input !== 'object' || !input.resource || typeof input.resource.toString !== 'function') {
		throw new TypeError('Text model acquisition requires an editor input resource');
	}
	if (input.encoding !== undefined) assertEncoding(input.encoding);
	if (input.initialText !== undefined && typeof input.initialText !== 'string') {
		throw new TypeError('Editor bootstrap content must be text');
	}
}

function modelText(content: TextResourceContent): string {
	// The buffer consumes the encoding BOM; any following U+FEFF belongs to the document.
	return content.encoding === 'utf8bom' || content.text.startsWith('\uFEFF') ? '\uFEFF' + content.text : content.text;
}
