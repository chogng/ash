import type { IResourceEditorInput, ISaveOptions } from '../../../common/editor.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import type { TextModelReference } from '../../../services/textmodelResolver/common/textModelResourceService.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { TEXT_FILE_WORKING_COPY_TYPE_ID, type IWorkingCopy } from '../../../services/workingCopy/common/workingCopy.js';

/** Borrows the canonical text state; changing editor types must not create another document. */
export class CustomTextEditorModel extends Disposable implements IWorkingCopy {
	readonly typeId = TEXT_FILE_WORKING_COPY_TYPE_ID;
	public readonly backupKind = 'text' as const;
	public readonly resource: URI;
	public readonly backupLabel: string | undefined;
	public readonly backupLanguageId: string | undefined;
	public readonly onDidChangeDirty: IWorkingCopy['onDidChangeDirty'];
	public readonly onDidChangeExternalChange: IWorkingCopy['onDidChangeExternalChange'];
	public readonly onDidChangeContent: IWorkingCopy['onDidChangeContent'];

	constructor(
		public readonly reference: TextModelReference,
		input: IResourceEditorInput,
		private readonly saveUntitled: (() => Promise<void | boolean>) | undefined,
		@IWorkingCopyService workingCopies: IWorkingCopyService,
	) {
		super();
		this._register(reference);
		this.resource = input.resource;
		this.backupLabel = input.label;
		this.backupLanguageId = input.languageId;
		this.onDidChangeDirty = reference.onDidChangeDirty;
		this.onDidChangeExternalChange = reference.onDidChangeExternalChange;
		this.onDidChangeContent = listener => reference.model.onDidChangeContent(() => listener());
		this._register(workingCopies.register(this));
	}

	public get isDirty(): boolean { return this.reference.isDirty; }
	public get hasExternalChange(): boolean { return this.reference.hasExternalChange; }
	public backup(): string { return this.reference.model.getText(); }
	public restoreBackup(content: string): void { this.reference.model.reset(content); }
	public async save(signal: AbortSignal, options?: ISaveOptions): Promise<void> {
		signal.throwIfAborted();
		if (this.resource.scheme === 'untitled') {
			if (!this.saveUntitled) {
				throw new Error('Untitled custom editor requires a save handler');
			}
			await this.saveUntitled();
		} else {
			await this.reference.save(signal, options);
		}
	}

	public async saveAs(resource: URI, signal: AbortSignal): Promise<void> {
		await this.reference.saveAs(resource, signal);
	}
	public revert(signal: AbortSignal): Promise<void> { return this.reference.revert(signal); }
}
