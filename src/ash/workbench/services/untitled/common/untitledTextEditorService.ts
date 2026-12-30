import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { TEXT_FILE_WORKING_COPY_TYPE_ID } from '../../workingCopy/common/workingCopy.js';
import { UntitledFileWorkingCopyManager } from '../../workingCopy/common/untitledFileWorkingCopyManager.js';
import { UntitledTextEditorModel, type IUntitledTextEditorModel } from './untitledTextEditorModel.js';

export interface INewUntitledTextEditorOptions {
	readonly initialValue?: string;
	readonly languageId?: string;
}

export interface IExistingUntitledTextEditorOptions extends INewUntitledTextEditorOptions {
	readonly untitledResource?: URI;
	/** Display name persisted with an Ash working-copy backup. */
	readonly label?: string;
}

/** Owns unsaved text identities and their references to the shared text model owner. */
export interface IUntitledTextEditorService extends IDisposable {
	readonly _serviceBrand: undefined;
	readonly onDidCreate: Event<IUntitledTextEditorModel>;
	readonly onDidChangeLabel: Event<IUntitledTextEditorModel>;
	readonly onWillDispose: Event<IUntitledTextEditorModel>;
	create(options?: IExistingUntitledTextEditorOptions): IUntitledTextEditorModel;
	get(resource: URI): IUntitledTextEditorModel | undefined;
	resolve(options?: IExistingUntitledTextEditorOptions): Promise<IUntitledTextEditorModel>;
	discardIfUnattached(model: IUntitledTextEditorModel): void;
	rename(resource: URI, label: string): IUntitledTextEditorModel | undefined;
	isUntitled(resource: URI): boolean;
	reset(): void;
}

export const IUntitledTextEditorService = createServiceIdentifier<IUntitledTextEditorService>('untitledTextEditorService');

export class UntitledTextEditorService extends Disposable implements IUntitledTextEditorService {
	declare readonly _serviceBrand: undefined;
	private readonly drafts: UntitledFileWorkingCopyManager<UntitledTextEditorModel>;
	private readonly created = this._register(new Emitter<IUntitledTextEditorModel>());
	private readonly labelChanged = this._register(new Emitter<IUntitledTextEditorModel>());
	private nextUntitledNumber = 1;
	public readonly onDidCreate = this.created.event;
	public readonly onDidChangeLabel = this.labelChanged.event;
	public readonly onWillDispose: Event<IUntitledTextEditorModel>;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this.drafts = this._register(instantiationService.createInstance(UntitledFileWorkingCopyManager<UntitledTextEditorModel>, TEXT_FILE_WORKING_COPY_TYPE_ID));
		this.onWillDispose = this.drafts.onWillDispose;
	}

	public create(options: IExistingUntitledTextEditorOptions = {}): IUntitledTextEditorModel {
		this.assertNotDisposed();
		let resource = options.untitledResource;
		if (resource) {
			if (!this.isUntitled(resource)) {
				throw new TypeError('Untitled editor resource must use the untitled scheme');
			}
			const existing = this.get(resource);
			if (existing) {
				return existing;
			}
			const number = /^\/Untitled-(\d+)$/u.exec(resource.path);
			if (number) {
				this.nextUntitledNumber = Math.max(this.nextUntitledNumber, Number(number[1]) + 1);
			}
		} else {
			// Session restoration can open a draft through a resource input before this service creates its model.
			do {
				resource = URI.parse(`${Schemas.untitled}:/Untitled-${this.nextUntitledNumber++}`);
			} while (this.drafts.isInUse(resource));
		}
		const name = options.label ?? (basename(resource) || resource.authority || resource.toString());
		const model = this.instantiationService.createInstance(UntitledTextEditorModel, resource, name, options.initialValue ?? '', options.languageId);
		this.drafts.add(model);
		this.created.fire(model);
		return model;
	}

	public get(resource: URI): IUntitledTextEditorModel | undefined {
		return this.drafts.get(resource);
	}

	public async resolve(options?: IExistingUntitledTextEditorOptions): Promise<IUntitledTextEditorModel> {
		const existing = options?.untitledResource && this.get(options.untitledResource);
		const model = existing ?? this.create(options);
		try {
			await model.resolve();
			return model;
		} catch (error) {
			if (!existing) this.discardIfUnattached(model);
			throw error;
		}
	}

	public discardIfUnattached(model: IUntitledTextEditorModel): void {
		this.drafts.discardIfUnattached(model.resource, model);
	}

	public rename(resource: URI, label: string): IUntitledTextEditorModel | undefined {
		const model = this.drafts.get(resource);
		if (model && model.name !== label) {
			model.setName(label);
			this.labelChanged.fire(model);
		}
		return model;
	}

	public isUntitled(resource: URI): boolean {
		return resource.scheme === Schemas.untitled;
	}

	public reset(): void {
		this.drafts.clear();
		this.nextUntitledNumber = 1;
	}
}
