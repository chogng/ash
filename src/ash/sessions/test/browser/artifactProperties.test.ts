import '../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { ViewContainerLocation } from '../../../workbench/common/views.js';
import { SessionsViewRegistry } from '../../common/views.js';
import { artifactPropertiesContainerId, type ArtifactPropertiesKind } from '../../contrib/artifact/common/artifactWorkspace.js';
import type { PropertiesViewPaneConstructor } from '../../contrib/artifact/browser/artifactProperties.js';
import { DataPropertiesViewPane } from '../../contrib/data/browser/dataPropertiesView.js';
import { CanvasPropertiesViewPane } from '../../contrib/canvasEditor/browser/canvasPropertiesView.js';
import { DesignPropertiesViewPane } from '../../contrib/design/browser/designPropertiesView.js';
import { DocsPropertiesViewPane } from '../../contrib/docs/browser/docsPropertiesView.js';
import { MotionPropertiesViewPane } from '../../contrib/motion/browser/motionPropertiesView.js';
import { SlidesPropertiesViewPane } from '../../contrib/slides/browser/slidesPropertiesView.js';
import { SheetPropertiesViewPane } from '../../contrib/sheets/browser/sheetPropertiesView.js';
import '../../contrib/artifact/browser/artifact.contribution.js';
import '../../contrib/canvasEditor/browser/canvasEditor.contribution.js';

test('Each artifact contribution registers its own properties container and pane when loaded', async () => {
	const contributions: Record<ArtifactPropertiesKind, { pane?: PropertiesViewPaneConstructor; preset?: 'basic' | 'layout'; load: () => Promise<unknown>; }> = {
		design: { pane: DesignPropertiesViewPane, load: () => import('../../contrib/design/browser/design.contribution.js') },
		slides: { pane: SlidesPropertiesViewPane, load: () => import('../../contrib/slides/browser/slides.contribution.js') },
		whiteboard: { preset: 'basic', load: () => import('../../contrib/whiteboard/browser/whiteboard.contribution.js') },
		motion: { pane: MotionPropertiesViewPane, load: () => import('../../contrib/motion/browser/motion.contribution.js') },
		brand: { preset: 'layout', load: () => import('../../contrib/brand/browser/brand.contribution.js') },
		docs: { pane: DocsPropertiesViewPane, load: () => import('../../contrib/docs/browser/docs.contribution.js') },
		sheet: { pane: SheetPropertiesViewPane, load: () => import('../../contrib/sheets/browser/sheets.contribution.js') },
		data: { pane: DataPropertiesViewPane, load: () => import('../../contrib/data/browser/data.contribution.js') },
	};
	for (const kind of Object.keys(contributions) as ArtifactPropertiesKind[]) {
		const id = artifactPropertiesContainerId(kind);
		assert.equal(SessionsViewRegistry.getViewContainer(id), undefined, `${kind} properties registered before its contribution`);
		const { pane, preset, load } = contributions[kind];
		await load();
		const container = SessionsViewRegistry.getViewContainer(id);
		assert.equal(container?.location, ViewContainerLocation.AuxiliaryBar);
		const views = SessionsViewRegistry.getViews(id);
		assert.deepEqual(views.map(view => view.id), [`${id}.view`]);
		assert.equal(views[0].title, container.title);
		const ctor = views[0].ctorDescriptor.ctor;
		if (pane) assert.equal(ctor, pane);
		else {
			assert.ok(ctor.prototype instanceof CanvasPropertiesViewPane);
			assert.deepEqual(views[0].ctorDescriptor.staticArguments, [{
				kind, preset, title: container.title, localizationKey: container.localizationKey,
			}]);
		}
	}
});
