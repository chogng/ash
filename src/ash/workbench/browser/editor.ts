import { localize } from '../../nls.js';
import type { IResourceEditorInput } from '../common/editor.js';
import { Emitter, type Event } from '../../base/common/event.js';
import { AbstractDisposable, Disposable, type IDisposable } from '../../base/common/lifecycle.js';
import type { IEditorPaneFactory } from '../services/editor/common/editorPaneService.js';
import type { EditorOpenOptions } from '../services/editor/common/editorService.js';
import { DocumentTypes, type DocumentType } from '../services/documentEditor/common/documentTypes.js';
import { EditorPaneMatch, type EditorPane, type EditorPaneCreationOptions } from './parts/editor/editorPane.js';
import type { EditorProfile } from '../services/documentEditor/browser/documentEditorProfile.js';
import type { ServicesAccessor } from '../../platform/instantiation/common/instantiation.js';

/** Resource matchers are pure; an editor can normalize requests into its own input model. */
export interface IEditorPaneDescriptor extends IEditorPaneFactory<EditorPane, EditorPaneCreationOptions> {
	readonly name: string;
	/** A self-contained input this static pane can restore before extension editors register. */
	readonly startupInputTypeId?: string;
	/** Only populated for product factories selected by an enabled built-in package. */
	readonly builtinExtensionId?: string;
	readonly documentType?: DocumentType;
	/** Binary/resource views can also host read-only attachment previews. */
	readonly resourceEditor?: boolean;
	canOpen(input: IResourceEditorInput): EditorPaneMatch;
	/** Create the editor's input, returning an already matching input unchanged. */
	createInput?(source: IResourceEditorInput): IResourceEditorInput;
	/** Resolve persisted resource migrations before routing or creating a pane. */
	resolveInput?(source: IResourceEditorInput, accessor: ServicesAccessor): Promise<IResourceEditorInput>;
	/** Resolves the live package's document semantics for host-owned creation and conversion. */
	resolveDocumentProfile?(): Promise<EditorProfile>;
}

export interface IEditorPaneRegistry {
	readonly onDidChange: Event<void>;
	registerEditorPane(descriptor: IEditorPaneDescriptor): IDisposable;
	getEditorPane(input: IResourceEditorInput, options?: EditorOpenOptions): IEditorPaneDescriptor | undefined;
	hasEditorPane(descriptor: IEditorPaneDescriptor): boolean;
	getEditorPanes(): readonly IEditorPaneDescriptor[];
	getEditorPanesForInput(input: IResourceEditorInput, options?: { readonly includeExplicit?: boolean; }): readonly IEditorPaneDescriptor[];
}

/** Product renderers are selected only by declarations in their built-in package. */
type BuiltinEditorPaneFactory = (options: EditorPaneCreationOptions, name: string) => ReturnType<IEditorPaneDescriptor['create']>;
interface BuiltinEditorPane {
	readonly create: BuiltinEditorPaneFactory;
	readonly resourceEditor?: boolean;
	readonly documentType?: Pick<DocumentType, 'id' | 'contentType'>;
	readonly createInput?: IEditorPaneDescriptor['createInput'];
}
const builtinEditorPaneFactories = new Map<string, BuiltinEditorPane>();

export function getBuiltinEditorPaneFactory(extensionId: string, editorId: string): BuiltinEditorPane | undefined {
	return builtinEditorPaneFactories.get(`${extensionId}/${editorId}`);
}

export function registerBuiltinEditorPane(extensionId: string, editorId: string, create: BuiltinEditorPaneFactory, options: Omit<BuiltinEditorPane, 'create'> = {}): void {
	const key = `${extensionId}/${editorId}`;
	if (builtinEditorPaneFactories.has(key)) {
		throw new Error(`Built-in editor factory is already registered: ${key}`);
	}
	builtinEditorPaneFactories.set(key, { create, ...options });
}

/** Owns editor declarations and matching; editor groups own the created panes. */
export class EditorPaneRegistry extends Disposable implements IEditorPaneRegistry {
	private readonly descriptors = new Map<string, IEditorPaneDescriptor>();
	private readonly staticEditors = new WeakSet<IEditorPaneDescriptor>();
	private readonly changeEmitter = this._register(new Emitter<void>());
	public readonly onDidChange: Event<void> = this.changeEmitter.event;

	public registerEditorPane(descriptor: IEditorPaneDescriptor): IDisposable {
		return this.registerEditorPanes([descriptor]);
	}

	/** Validate an entire package before changing the available editors. */
	public registerEditorPanes(initial: readonly IEditorPaneDescriptor[]): IDisposable & { replace(descriptors: readonly IEditorPaneDescriptor[]): void; } {
		let owned: readonly IEditorPaneDescriptor[] = [];
		const documentTypes = DocumentTypes.registerTypes();
		const replace = (descriptors: readonly IEditorPaneDescriptor[]): void => {
			const identifiers = new Set<string>();
			for (const descriptor of descriptors) {
				validateDescriptor(descriptor);
				const existing = this.descriptors.get(descriptor.id);
				if (identifiers.has(descriptor.id) || existing && !owned.includes(existing)) {
					throw new Error(`Editor pane is already registered: ${descriptor.id}`);
				}
				identifiers.add(descriptor.id);
			}
			if (owned.length === 0 && descriptors.length === 0) { return; }
			documentTypes.replace(descriptors.flatMap(descriptor => descriptor.documentType ? [descriptor.documentType] : []));
			for (const descriptor of owned) { this.descriptors.delete(descriptor.id); }
			owned = [...descriptors];
			for (const descriptor of owned) { this.descriptors.set(descriptor.id, descriptor); }
			this.changeEmitter.fire();
		};
		try {
			replace(initial);
		} catch (error) {
			documentTypes.dispose();
			throw error;
		}
		return new EditorPaneRegistration(replace, documentTypes);
	}

	/** Product contributions retain their declarations for the module lifetime. */
	public registerStatic(descriptor: IEditorPaneDescriptor): void {
		this.staticEditors.add(descriptor);
		this._register(this.registerEditorPane(descriptor));
	}

	public hasStaticEditor(id: string): boolean {
		const descriptor = this.descriptors.get(id);
		return descriptor !== undefined && this.staticEditors.has(descriptor);
	}

	public canRestoreBeforeExtensions(id: string | undefined, inputTypeId: string): boolean {
		const descriptor = id && this.descriptors.get(id);
		return !!descriptor && this.staticEditors.has(descriptor) && !!descriptor.startupInputTypeId && descriptor.startupInputTypeId === inputTypeId;
	}

	public hasEditorPane(descriptor: IEditorPaneDescriptor): boolean {
		return this.descriptors.get(descriptor.id) === descriptor;
	}

	public getEditorPanes(): readonly IEditorPaneDescriptor[] {
		return [...this.descriptors.values()];
	}

	/** Registration order breaks ties between equally suitable panes. */
	public getEditorPanesForInput(input: IResourceEditorInput, options?: { readonly includeExplicit?: boolean; }): readonly IEditorPaneDescriptor[] {
		const minimumMatch = options?.includeExplicit ? EditorPaneMatch.ExplicitOnly : EditorPaneMatch.Optional;
		return Array.from(this.descriptors.values())
			.map((descriptor, index) => {
				const match = descriptor.canOpen(input);
				validateMatch(match, descriptor.id);
				return { descriptor, index, match };
			})
			.filter(({ match }) => match >= minimumMatch)
			.sort((left, right) => right.match - left.match || left.index - right.index)
			.map(({ descriptor }) => descriptor);
	}

	public getEditorPane(input: IResourceEditorInput, options: EditorOpenOptions = {}): IEditorPaneDescriptor | undefined {
		const preferredEditorId = options.preferredEditorId;
		if (preferredEditorId !== undefined) {
			const preferred = this.descriptors.get(preferredEditorId);
			if (!preferred) {
				throw new RangeError(`Unknown editor pane '${preferredEditorId}'`);
			}
			if (preferred.canOpen(input) === EditorPaneMatch.None) {
				throw new RangeError(`Editor pane '${preferredEditorId}' cannot open ${input.resource}`);
			}
			return preferred;
		}
		const pane = this.getEditorPanesForInput(input)[0];
		if (!pane && DocumentTypes.requiresProvider(input)) {
			throw new Error(localize('extensions.clientEditor.packageUnavailable', 'The editor extension package is unavailable.'));
		}
		return pane;
	}

}

class EditorPaneRegistration extends AbstractDisposable {
	constructor(private readonly update: (descriptors: readonly IEditorPaneDescriptor[]) => void, private readonly documentTypes: IDisposable) {
		super();
	}

	public replace(descriptors: readonly IEditorPaneDescriptor[]): void {
		this.assertNotDisposed();
		this.update(descriptors);
	}

	protected override disposeCore(): void {
		this.update([]);
		this.documentTypes.dispose();
	}
}

/** Shared by product contributions and every editor host in the module realm. */
export const EditorPanes = new EditorPaneRegistry();

export function registerEditorPane(descriptor: IEditorPaneDescriptor): void {
	EditorPanes.registerStatic(descriptor);
}

function validateDescriptor(descriptor: IEditorPaneDescriptor): void {
	if (!/^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(descriptor.id)) {
		throw new TypeError(`Invalid editor pane ID: ${descriptor.id}`);
	}
	if (descriptor.name.trim().length === 0) {
		throw new TypeError(`Editor pane '${descriptor.id}' requires a name`);
	}
}

function validateMatch(match: EditorPaneMatch, editorId: string): void {
	if (match !== EditorPaneMatch.None && match !== EditorPaneMatch.ExplicitOnly && match !== EditorPaneMatch.Optional && match !== EditorPaneMatch.Builtin && match !== EditorPaneMatch.Default) {
		throw new TypeError(`Editor pane '${editorId}' returned an invalid match`);
	}
}
