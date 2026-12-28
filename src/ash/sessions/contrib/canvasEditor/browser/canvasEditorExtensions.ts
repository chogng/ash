import { registerCanvasModeAction, type CanvasModeAction } from './canvasEditorActions.js';
import type { CanvasEditorMode } from '../common/config/canvasEditorConfiguration.js';
import { CanvasTextEditor } from './text/canvasTextEditor.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import type { CanvasEditorContributionContext, CanvasEditorContributionFactory, ICanvasEditorExtensions, ICanvasEditorContribution } from './canvasEditorBrowser.js';
import { CanvasEditorView } from './view/canvasEditorView.js';
import { CanvasDrawingController } from './controller/canvasDrawingController.js';
import { CanvasPropertiesWidget } from './properties/canvasPropertiesWidget.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';

interface CanvasEditorContributionDescriptor {
	readonly mode?: CanvasModeAction & { readonly id: CanvasEditorMode; };
	create(context: CanvasEditorContributionContext, services: IInstantiationService): ICanvasEditorContribution | undefined;
}

const contributions = new Map<string, CanvasEditorContributionDescriptor>();

export function registerCanvasEditorContribution(id: string, descriptor: CanvasEditorContributionDescriptor): void {
	if (contributions.has(id)) throw new Error(`Duplicate canvas editor contribution: ${id}`);
	if (descriptor.mode) registerCanvasModeAction(descriptor.mode.id, descriptor.mode);
	contributions.set(id, descriptor);
}

/** Product assembly selects concrete features; the browser editor consumes only their contracts. */
export function createCanvasEditorContributionFactory(instantiationService: IInstantiationService): CanvasEditorContributionFactory {
	return {
		floatingToolbarMenuId: Menus.ArtifactFloatingToolbar,
		createCanvasView: ownerDocument => instantiationService.createInstance(CanvasEditorView, ownerDocument),
		createFeatures: context => createCanvasEditorContributions(context, instantiationService),
	};
}

function createCanvasEditorContributions(context: CanvasEditorContributionContext, instantiationService: IInstantiationService): ICanvasEditorExtensions {
	const resources = new DisposableStore();
	try {
		const { ownerDocument, workingCopy, commands, selection } = context;
		const text = resources.add(instantiationService.createInstance(CanvasTextEditor, context));
		const byId = new Map<string, ICanvasEditorContribution>();
		const byMode = new Map<CanvasEditorMode, ICanvasEditorContribution>();
		resources.add(toDisposable(() => {
			byId.clear();
			byMode.clear();
		}));
		const exportFormats = new Map<string, () => Promise<void>>([
			['svg', () => context.runFileOperation(() => workingCopy.exportDocument())],
		]);
		for (const [id, descriptor] of contributions) {
			// Modes also contribute commands and export formats even when their toolbar is hidden.
			if (workingCopy.isPageBased && descriptor.mode) continue;
			const contribution = descriptor.create(context, instantiationService);
			if (!contribution) continue;
			byId.set(id, resources.add(contribution));
			if (descriptor.mode) byMode.set(descriptor.mode.id, contribution);
			for (const [format, run] of contribution.exportFormats ?? []) {
				if (exportFormats.has(format)) throw new Error(`Duplicate canvas export format: ${format}`);
				exportFormats.set(format, run);
			}
		}
		const tools = [...byId.values()].find(feature => feature.createShape || feature.toolMenu);
		const drawing = resources.add(new CanvasDrawingController({ ...context, createShape: tools?.createShape?.bind(tools), createText: tools?.createText?.bind(tools) }, commands));
		const properties = resources.add(instantiationService.createInstance(CanvasPropertiesWidget, ownerDocument, workingCopy, commands, selection, () => context.renderCanvas(), exportFormats, text, () => context.focusCanvas()));
		return Object.assign(resources, { drawing, text, properties, byId, byMode, tools });
	} catch (error) {
		resources.dispose();
		throw error;
	}
}
