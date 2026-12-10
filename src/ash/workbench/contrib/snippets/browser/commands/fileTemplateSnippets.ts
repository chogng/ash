import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId } from '../../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import type { ExtensionFileTemplateDefinition } from '../../../../services/extensions/common/extensionFileTemplate.js';
import { IExtensionService } from '../../../../services/extensions/common/extensionService.js';
import { UntitledTextEditorInput } from '../../../../services/untitled/common/untitledTextEditorInput.js';
import { IUntitledTextEditorService } from '../../../../services/untitled/common/untitledTextEditorService.js';

interface FileTemplateQuickPickItem extends IQuickPickItem {
	readonly template: ExtensionFileTemplateDefinition;
}

export class NewFileFromTemplateAction extends Action2 {
	constructor() {
		const title = localize2({ bundle: 'ash', key: 'workbench.newFileFromTemplate' }, 'New File from Template');
		super({
			id: 'workbench.action.files.newFileFromTemplate',
			title,
			tooltip: title,
			f1: true,
			menu: { id: MenuId.MenubarFileMenu, group: '1_file', order: 0 },
		});
	}

	override run(accessor: ServicesAccessor): void {
		const { templates } = accessor.get(IExtensionService).fileTemplates.currentCatalog;
		if (templates.length === 0) return;

		const untitledEditors = accessor.get(IUntitledTextEditorService);
		const editorPart = accessor.get(IEditorPart);
		const disposables = new DisposableStore();
		const picker = disposables.add(accessor.get(IQuickInputService).createQuickPick<FileTemplateQuickPickItem>());
		picker.placeholder = localize({ bundle: 'ash', key: 'workbench.newFileFromTemplate.placeholder' }, 'Select a file template');
		picker.items = templates.map(template => ({
			template,
			label: template.label,
			description: template.extensionId,
			...(template.description === undefined ? {} : { detail: template.description }),
		}));
		disposables.add(picker.onDidAccept(() => {
			const item = picker.selectedItems[0];
			if (!item) return;
			picker.hide();
			const untitled = untitledEditors.create({ initialValue: item.template.body, languageId: item.template.languageId });
			void editorPart.openEditor(new UntitledTextEditorInput(untitled)).catch(error => console.error('Could not create file from extension template', error));
		}));
		disposables.add(picker.onDidHide(() => disposables.dispose()));
		picker.show();
	}
}
