import type { FileReadOperation } from '../../../../platform/files/common/files.js';
import { toDisposable, type IDisposable, type IReference } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import type { ITextModel } from '../../../../editor/common/model.js';
import {
	ITextModelService,
	createResolvedTextEditorModelReference,
	type IResolvedTextEditorModel,
	type ITextModelContentProvider,
} from '../../../../editor/common/services/resolverService.js';
import { BaseTextEditorModel } from '../../../common/editor/textEditorModel.js';
import { TextResourceEditorModel } from '../../../common/editor/textResourceEditorModel.js';
import {
	ITextModelResourceService,
	type ITextModelResourceService as ITextModelResourceServiceContract,
} from './textModelResourceService.js';

/** Resolves Workbench resources through the existing reference-counted text model owner. */
export class TextModelResolverService implements ITextModelService {
	declare readonly _serviceBrand: undefined;
	private readonly contentProviders = new Map<string, ITextModelContentProvider>();
	private readonly providerModelReferences = new Map<ITextModel, number>();

	constructor(@ITextModelResourceService private readonly models: ITextModelResourceServiceContract) { }

	async createModelReference(resource: URI, options?: { readonly readFile: FileReadOperation; }): Promise<IReference<IResolvedTextEditorModel>> {
		const provider = options ? undefined : this.contentProviders.get(resource.scheme);
		if (provider) {
			const model = await provider.provideTextContent(resource);
			if (!model || model.isDisposed()) throw new ReferenceError(`Text model not found: ${resource.toString()}`);
			if (provider.managesModelLifetime) return createResolvedTextEditorModelReference(model, () => { });
			this.providerModelReferences.set(model, (this.providerModelReferences.get(model) ?? 0) + 1);
			const release = toDisposable(() => this.releaseProviderModel(model));
			const object = new TextResourceEditorModel({ object: model, ...release });
			return this.createReference(object);
		}
		const reference = await this.models.acquire({ resource, ...(options ? { readFile: options.readFile } : {}) }, new AbortController().signal);
		const object = new BaseTextEditorModel(reference.model, false);
		return this.createReference(object, reference);
	}

	private createReference(object: BaseTextEditorModel, backing?: IDisposable): IReference<IResolvedTextEditorModel> {
		if (!object.isResolved()) {
			backing?.dispose();
			object.dispose();
			throw new ReferenceError('Resolved text model was disposed before it could be acquired');
		}
		const release = toDisposable(() => {
			try {
				object.dispose();
			} finally {
				backing?.dispose();
			}
		});
		return { object, ...release };
	}

	registerTextModelContentProvider(scheme: string, provider: ITextModelContentProvider): IDisposable {
		if (this.contentProviders.has(scheme)) throw new Error(`Text model content provider already registered: ${scheme}`);
		this.contentProviders.set(scheme, provider);
		return toDisposable(() => {
			if (this.contentProviders.get(scheme) === provider) this.contentProviders.delete(scheme);
		});
	}

	canHandleResource(resource: URI): boolean {
		return resource.scheme === 'file' || this.contentProviders.has(resource.scheme);
	}

	private releaseProviderModel(model: ITextModel): void {
		const references = this.providerModelReferences.get(model);
		if (references === undefined) return;
		if (references > 1) {
			this.providerModelReferences.set(model, references - 1);
			return;
		}
		this.providerModelReferences.delete(model);
		model.dispose();
	}
}
