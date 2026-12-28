import { localize2 } from '../../../../nls.js';
import type { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import type { CanvasKind } from '../common/canvasKinds.js';
import { registerArtifactProperties, type ArtifactPropertiesOptions, type PropertiesViewPaneConstructor } from '../../artifact/browser/artifactProperties.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import { canvasLayoutHelp } from './properties/canvasPropertiesHelp.js';
import { CanvasPropertiesViewPane } from './canvasPropertiesView.js';

export interface CanvasPropertiesOptions extends ArtifactPropertiesOptions {
	readonly kind: CanvasKind | ArtifactWorkspaceId;
}

type CanvasPropertiesPane = PropertiesViewPaneConstructor<CanvasPropertiesViewPane, CanvasPropertiesOptions>;
type CanvasPropertiesPreset = CanvasPropertiesOptions & { readonly preset: 'basic' | 'layout'; };

export function registerCanvasProperties(contribution: CanvasPropertiesPane | CanvasPropertiesPreset): void {
	const pane = typeof contribution === 'function' ? contribution : createPropertiesPane(contribution);
	registerArtifactProperties(pane, {
		show: localize2('sessions.artifacts.showCanvasProperties', 'Show Canvas Properties'),
		hide: localize2('sessions.artifacts.hideCanvasProperties', 'Hide Canvas Properties'),
	});
}

function createPropertiesPane(options: CanvasPropertiesPreset): CanvasPropertiesPane {
	return class extends CanvasPropertiesViewPane {
		static readonly properties = options;

		protected override renderProperties({ properties }: CanvasEditorWidget): void {
			const { domNode, page, shapeSections } = properties;
			domNode.append(page);
			if (options.preset === 'layout') domNode.append(properties.components, properties.resources);
			domNode.append(...shapeSections);
			if (options.preset === 'layout') domNode.append(properties.layoutGuide);
			domNode.append(properties.getExportSection());
		}

		protected override getSectionHelp(editor?: CanvasEditorWidget): string[] {
			const pageView = editor?.workingCopy.pageViewOptions;
			if (pageView) return [pageView.propertiesHelp()];
			const help = super.getSectionHelp();
			if (options.preset === 'layout') help.push(canvasLayoutHelp());
			return help;
		}
	};
}
