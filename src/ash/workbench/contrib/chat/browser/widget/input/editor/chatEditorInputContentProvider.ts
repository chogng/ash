import { Disposable } from '../../../../../../../base/common/lifecycle.js';
import type { URI } from '../../../../../../../base/common/uri.js';
import { IModelService } from '../../../../../../../editor/common/services/model.js';
import type { ITextModel } from '../../../../../../../editor/common/model.js';
import { ITextModelService, type ITextModelContentProvider } from '../../../../../../../editor/common/services/resolverService.js';
import { CHAT_INPUT_LANGUAGE_ID } from './chatInputCompletions.js';
import { chatInputScheme } from '../chatInputEditorRegistry.js';

/** Resolve paste and workspace edits to the live composer. A closed draft must never be recreated by a late edit. */
export class ChatInputBoxContentProvider extends Disposable implements ITextModelContentProvider {
	readonly managesModelLifetime = true;

	constructor(
		@ITextModelService textModels: ITextModelService,
		@IModelService private readonly models: IModelService,
	) {
		super();
		this._register(textModels.registerTextModelContentProvider(chatInputScheme, this));
	}

	async provideTextContent(resource: URI): Promise<ITextModel | null> {
		if (resource.scheme !== chatInputScheme) return null;
		const model = this.models.getModel(resource);
		return model && !model.isDisposed() && model.getLanguageId() === CHAT_INPUT_LANGUAGE_ID ? model : null;
	}
}
