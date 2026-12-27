import type { IAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IAssetLibraryService } from '../../assets/browser/assetLibraryService.js';
import { saveToLibrary } from '../../assets/browser/assetsActions.js';
import type { CanvasShape } from '../common/model/canvasDocument.js';
import type { ICanvasEditorContribution } from './canvasEditorBrowser.js';
import { registerCanvasEditorContribution } from './canvasEditorExtensions.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';

/** Translate a canvas selection to a library copy without exposing the document to Assets. */
class CanvasAssetActions extends Disposable implements ICanvasEditorContribution {
	constructor(private readonly document: CanvasWorkingCopy, private readonly services: ServicesAccessor) { super(); }

	getSelectionActions(shape: CanvasShape): readonly IAction[] {
		if (shape.kind !== 'image' && shape.kind !== 'text') return [];
		const label = localize('sessions.assets.saveSelection', 'Save to library');
		const action = (save: (library: IAssetLibraryService) => Promise<void>): IAction => ({
			id: 'sessions.design.saveToLibrary', label, tooltip: label, enabled: !this.document.isBusy,
			run: () => saveToLibrary(this.services, save),
		});
		if (shape.kind === 'text') return shape.text.trim() ? [action(library => library.addText(shape.text))] : [];
		const image = this.document.model.value.assets.find(asset => asset.id === shape.assetId);
		const version = image?.versions.find(item => item.id === shape.assetVersionId);
		if (!image || !version || version.video) return [];
		return [action(library => {
			const blob = new Blob([new Uint8Array(this.document.readMedia(version))], { type: version.mediaType });
			return library.addImage(blob, image.name);
		})];
	}
}

registerCanvasEditorContribution('canvas.assets', {
	create: ({ workingCopy }, services) => services.getOptional(IAssetLibraryService) ? new CanvasAssetActions(workingCopy, services) : undefined,
});
