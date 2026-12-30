import { testSessionLookup } from '../../../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { testSessionPanes } from '../../../../test/browser/testSessionPanes.js';
import { ISessionEditorWorkingSetService } from '../../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { CanvasesEnabledSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { ConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { IEditorPart } from '../../../../../workbench/browser/parts/editor/editorPart.js';
import type { ICanvasOwner } from '../../../../../workbench/common/canvasReference.js';
import type { CanvasInput } from '../../../../../workbench/contrib/canvases/common/canvas.js';
import type { IEditorGroup } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionsViewSelection } from '../../../../../workbench/services/sessions/browser/visibleSessions.js';
import { SessionCanvasContextService } from '../../electron-browser/sessionCanvasService.js';
import { IAgentHostCanvasCollection } from '../../../../../workbench/contrib/canvases/common/agentHostCanvas.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';

import { IPinnedCanvasService } from '../../../../../workbench/contrib/sessions/browser/pinnedCanvases.js';

suite('Sessions Canvas ownership', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('uses the selected Session and Thread independently of the visible Chat widget', async () => {
		using resources = new DisposableStore();
		const services = resources.add(new InstantiationService());
		const changed = resources.add(new Emitter<void>());
		const registry = new ConfigurationRegistry();
		registry.registerConfiguration({ key: CanvasesEnabledSettingId, defaultValue: true, parse: value => value as boolean });
		const configuration = resources.add(new InMemoryConfigurationService(registry));
		const selection = { kind: 'session', active: { session: { sessionId: 'source-session' }, threadId: 'source-thread' } } as SessionsViewSelection;
		const visibleSelections = [selection];
		services.registerInstance(ISessionsService, {
			onDidChange: changed.event, ...testSessionPanes({ visible: () => (visibleSelections), code: () => { return visibleSelections[0]; } }),
		} as unknown as ISessionsService);
		const backgroundGroup = { id: 1, inputs: [], isLocked: false };
		const documentGroup = { id: 2, inputs: [] as CanvasInput[], isLocked: false };
		services.registerInstance(IEditorPart, { groups: [backgroundGroup, documentGroup], activeGroup: backgroundGroup } as unknown as IEditorPart);
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IAgentHostCanvasCollection, { createContext: (owner: ICanvasOwner) => ({ owner, canvases: constObservable([]) }) } as unknown as IAgentHostCanvasCollection);
		services.registerInstance(ISessionEditorWorkingSetService, {
			_serviceBrand: undefined,
			restoreState: constObservable({ owner: undefined, restoring: false, applying: false }),
			isRestoringEditors: false,
			getViewState: () => assert.fail('Canvas does not select a view'),
			getArtifactWorkingSet: () => undefined,
			saveArtifactWorkingSet: () => { },
			pruneProjectWorkingSets: () => assert.fail('Canvas does not reconcile project catalogs'),
			start: () => assert.fail('Canvas does not start working-set restoration'),
			whenSettled: async () => { },
			captureOutgoingEditors: async () => { },
			checkpoint: async () => { },
			checkpointEntry: async () => { },
			registerEditorToRetain: () => Disposable.None,
			shouldRetainEditor: () => false,
			hasDraftEditors: () => false,
		});
		services.registerInstance(ILayoutService, { suppressEditorPartAutoVisibility: () => Disposable.None } as unknown as ILayoutService);
		services.registerInstance(ISessionsManagementService, { ...testSessionLookup, onDidChange: Event.None, state: 'loading', sessions: [] } as unknown as ISessionsManagementService);
		services.registerInstance(IPinnedCanvasService, { entries: constObservable([]), selected: constObservable(undefined) } as unknown as IPinnedCanvasService);
		const context = resources.add(services.createInstance(SessionCanvasContextService));
		const owner: ICanvasOwner = { providerId: 'local-agent-host', session: URI.parse('ash-session:/source-session'), chat: URI.parse('ash-thread:/source-thread') };
		const input = {} as CanvasInput;
		assert.equal(context.getEditorGroup(owner, input, false), undefined, 'New Canvases must not select the active group of a background working set');
		assert.equal(context.getEditorGroup(owner, input, true), undefined);
		documentGroup.inputs.push(input);
		assert.equal(context.getEditorGroup(owner, input, false), documentGroup as unknown as IEditorGroup);
		assert.equal(context.isOwnerVisible(owner), true);
		assert.deepEqual(context.getActiveContext()?.owner, owner);
		assert.equal(context.isOwnerVisible({ ...owner, session: URI.parse('ash-session:/other-session') }), false);
		assert.equal(context.isOwnerVisible({ ...owner, providerId: 'remote-provider' }), false);
		assert.equal(context.isOwnerVisible({ ...owner, chat: URI.parse('ash-thread:/other-thread') }), false);
		if (selection.kind !== 'session') assert.fail();
		const peer = { ...selection.active, threadId: 'peer' };
		visibleSelections[0] = { kind: 'session', active: peer };
		changed.fire();
		assert.equal(context.isOwnerVisible(owner), false);
		visibleSelections[0] = selection;
		changed.fire();
		assert.equal(context.isOwnerVisible(owner), true);
		let notifications = 0;
		resources.add(context.onDidChangeVisibility(() => notifications++));
		visibleSelections.splice(0); changed.fire();
		assert.equal(context.isOwnerVisible(owner), false);
		assert.equal(context.getActiveContext(), undefined);
		visibleSelections.push(selection); changed.fire();
		await configuration.updateValue(CanvasesEnabledSettingId, false);
		assert.equal(context.isOwnerVisible(owner), false);
		assert.equal(notifications, 3);
	});
});
