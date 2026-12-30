import '../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { ViewContainerLocation } from '../../../workbench/common/views.js';
import { SessionsViewRegistry } from '../../common/views.js';
import type { ChatCreationKind } from '../../../workbench/services/sessions/common/session.js';
import { artifactPropertiesContainerId } from '../../contrib/artifact/common/artifactWorkspace.js';
import type { PropertiesViewPaneConstructor } from '../../contrib/artifact/browser/artifactProperties.js';
import { DataPropertiesViewPane } from '../../contrib/data/browser/dataEditor.js';
import { DocsPropertiesViewPane } from '../../contrib/docs/browser/docsPropertiesView.js';
import { SlidesPropertiesViewPane } from '../../contrib/slides/browser/slidesPropertiesView.js';
import { SheetPropertiesViewPane } from '../../contrib/sheets/browser/sheetsEditor.js';
import '../../contrib/artifact/browser/artifact.contribution.js';
import '../../contrib/canvasEditor/browser/canvasEditor.contribution.js';

test('Each artifact contribution registers its own properties container and pane when loaded', async () => {
	const contributions: Record<ChatCreationKind, () => Promise<PropertiesViewPaneConstructor>> = {
		design: async () => (await import('../../contrib/design/browser/design.contribution.js')).DesignPropertiesViewPane,
		slides: async () => { await import('../../contrib/slides/browser/slides.contribution.js'); return SlidesPropertiesViewPane; },
		whiteboard: async () => (await import('../../contrib/whiteboard/browser/whiteboard.contribution.js')).WhiteboardPropertiesViewPane,
		motion: async () => (await import('../../contrib/motion/browser/motion.contribution.js')).MotionPropertiesViewPane,
		docs: async () => { await import('../../contrib/docs/browser/docs.contribution.js'); return DocsPropertiesViewPane; },
		sheet: async () => { await import('../../contrib/sheets/browser/sheets.contribution.js'); return SheetPropertiesViewPane; },
		data: async () => { await import('../../contrib/data/browser/data.contribution.js'); return DataPropertiesViewPane; },
	};
	for (const kind of Object.keys(contributions) as ChatCreationKind[]) {
		const id = artifactPropertiesContainerId(kind);
		assert.equal(SessionsViewRegistry.getViewContainer(id), undefined, `${kind} properties registered before its contribution`);
		const pane = await contributions[kind]();
		const container = SessionsViewRegistry.getViewContainer(id);
		assert.equal(container?.location, ViewContainerLocation.AuxiliaryBar);
		const views = SessionsViewRegistry.getViews(id);
		assert.deepEqual(views.map(view => view.id), [`${id}.view`]);
		assert.equal(views[0].title, container.title);
		assert.equal(views[0].ctorDescriptor.ctor, pane);
		assert.deepEqual(views[0].ctorDescriptor.staticArguments, [pane.properties]);
	}
});
