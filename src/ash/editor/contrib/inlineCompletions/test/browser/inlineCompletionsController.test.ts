import { registerTestCodeEditorFeatures } from '../../../../../../../test/fixtures/codeEditorFeatures.js';
import { after as afterCodeFeatures } from 'mocha';
import '../../../../test/browser/testEditorDom.js';
import { IAccessibilitySignalService } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { InlineCompletionTriggerKind, type InlineCompletionsProvider } from '../../../../common/languages.js';
import { createTestLanguageConfigurationService } from '../../../../test/common/modes/testLanguageConfigurationService.js';
import { ILanguageConfigurationService } from '../../../../common/languages/languageConfigurationRegistry.js';
import { ILanguageFeatureDebounceService, LanguageFeatureDebounceService } from '../../../../common/services/languageFeatureDebounce.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IInlineCompletionsService, InlineCompletionsService } from '../../../../browser/services/inlineCompletionsService.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { TriggerInlineEditCommandsRegistry } from '../../../../browser/triggerInlineEditCommandsRegistry.js';
import { LanguageFeatureRegistry } from '../../../../common/languageFeatureRegistry.js';
import { Selection } from '../../../../common/core/selection.js';
import { Position } from '../../../../common/core/position.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { createTestCursorsController } from '../../../../test/common/testCursorConfiguration.js';
import type { IModelDeltaDecoration, ICursorStateComputer, IIdentifiedSingleEditOperation } from '../../../../common/model.js';
import { type ICodeEditor } from '../../../../browser/editorBrowser.js';
import type { TextModelEditSource } from '../../../../common/textModelEditSource.js';
import { type CursorsController } from '../../../../common/cursor/cursor.js';
import { type ICursorSelectionChangedEvent } from '../../../../common/cursorEvents.js';
import { type TextMeasurer } from '../../../../common/viewModel.js';
import { EditorOptions, type EditorOption } from '../../../../common/config/editorOptions.js';
import { IDataChannelService, type IDataChannelEvent } from '../../../../../platform/dataChannel/common/dataChannel.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';

function registerCompletionTelemetry(services: InstantiationService): IDataChannelEvent[] {
	const events: IDataChannelEvent[] = [];
	services.registerInstance(ITelemetryService, NullTelemetryService);
	services.registerInstance(IDataChannelService, {
		_serviceBrand: undefined,
		onDidSendData: Event.None,
		getDataChannel: channelId => ({ sendData: data => events.push({ channelId, data }) }),
	});
	return events;
}

class TestResizeObserver {
	observe(): void { }
	unobserve(): void { }
	disconnect(): void { }
}

const { TestView: View } = await import('../../../../test/browser/viewModel/testViewModel.js');
const { InlineCompletionsController } = await import('../../browser/controller/inlineCompletionsController.js');


test('Registered editor commands retrigger inline completions after their edit', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const container = dom.window.document.querySelector<HTMLElement>('main')!;
	using model = new TextModel('abc');
	using selections = createTestCursorsController(model, [Selection.fromPositions(new Position((0) + 1, (3) + 1))]);
	using viewport = new View({ container, model, lineHeight: 20, textMeasurer: new FixedTextMeasurer(), selectionController: selections });
	viewport.layout({ width: 200, height: 40 });
	const providers = new LanguageFeatureRegistry<InlineCompletionsProvider>();
	const requests: InlineCompletionTriggerKind[] = [];
	let provided!: () => void;
	const ready = new Promise<void>(resolve => { provided = resolve; });
	using provider = providers.register('plaintext', {
		provideInlineCompletions: (_model, _position, context) => {
			requests.push(context.triggerKind);
			provided();
			return { items: [{ insertText: ' completion' }] };
		},
	});
	using inlineCompletionsService = new InlineCompletionsService();
	using commands = new Emitter<{ readonly commandId: string; }>();
	const commandId = 'editor.test.inlineCompletionTrigger';
	TriggerInlineEditCommandsRegistry.registerCommand(commandId);
	using services = new InstantiationService();
	const cues: string[] = [];
	services.registerInstance(IAccessibilitySignalService, { _serviceBrand: undefined, playSignal: async signal => { cues.push(signal.settingsKey); }, playSignalLoop: () => { throw new Error('Unexpected loop'); } });
	const telemetry = registerCompletionTelemetry(services);
	using contexts = new ContextKeyService();
	services.registerInstance(IContextKeyService, contexts);
	services.registerInstance(IInlineCompletionsService, inlineCompletionsService);
	services.registerInstance(ILanguageFeatureDebounceService, new LanguageFeatureDebounceService());
	using configurations = createTestLanguageConfigurationService();
	services.registerInstance(ILanguageConfigurationService, configurations);
	using controller = services.createInstance(InlineCompletionsController, editorFor(model, selections), viewport, model, providers, commands.event, (error: unknown) => { throw error; });

	commands.fire({ commandId: 'editor.test.unrelatedCommand' });
	await flushPromises();
	assert.deepEqual(requests, []);
	commands.fire({ commandId });
	commands.fire({ commandId });
	assert.deepEqual(requests, []);
	await ready;
	await flushPromises();
	assert.deepEqual(requests, [InlineCompletionTriggerKind.Automatic]);
	assert.deepEqual(cues, ['accessibility.signals.inlineSuggestion']);
	viewport.render(true, true);
	assert.equal(model.getLineInjectedText(1)[0]?.options.content, ' completion');
	assert.equal(model.getText(), 'abc');
	selections.setSelections([Selection.fromPositions(new Position(1, 2))]);
	assert.equal(model.getLineInjectedText(1).length, 0);
	await controller.trigger();
	assert.equal(contexts.getValue('inlineSuggestionVisible'), true);
	controller.dispose();
	assert.deepEqual(telemetry.map(event => ({ channelId: event.channelId, eventName: (event.data as { eventName: string; }).eventName, accepted: (event.data as { data: { accepted: boolean; }; }).data.accepted })), [
		{ channelId: 'editTelemetry', eventName: 'inlineCompletion.endOfLife', accepted: false },
		{ channelId: 'editTelemetry', eventName: 'inlineCompletion.endOfLife', accepted: false },
	]);
	assert.equal(contexts.getValue('inlineSuggestionVisible'), false);
	assert.equal(model.getLineInjectedText(1).length, 0);

	dom.window.close();
});

test('inline completion acceptance applies additional edits and undoes atomically', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	const container = dom.window.document.querySelector<HTMLElement>('main')!;
	using model = new TextModel('name = ', { languageId: 'plaintext' });
	using selections = createTestCursorsController(model, [Selection.fromPositions(new Position(1, 8))]);
	using viewport = new View({ container, model, lineHeight: 20, textMeasurer: new FixedTextMeasurer(), selectionController: selections });
	viewport.layout({ width: 200, height: 40 });
	const providers = new LanguageFeatureRegistry<InlineCompletionsProvider>();
	using provider = providers.register('plaintext', {
		provideInlineCompletions: () => ({
			items: [{
				insertText: 'value',
				additionalTextEdits: [{ range: new Selection(1, 1, 1, 1), text: 'const ' }],
			}]
		}),
	});
	using service = new InlineCompletionsService();
	using services = new InstantiationService();
	const cues: string[] = [];
	services.registerInstance(IAccessibilitySignalService, { _serviceBrand: undefined, playSignal: async signal => { cues.push(signal.settingsKey); }, playSignalLoop: () => { throw new Error('Unexpected loop'); } });
	const telemetry = registerCompletionTelemetry(services);
	services.registerInstance(IContextKeyService, new ContextKeyService());
	assert.throws(() => services.createInstance(InlineCompletionsController, editorFor(model, selections), viewport, model, providers, undefined, (error: unknown) => { throw error; }), /Unknown service/);
	services.registerInstance(IInlineCompletionsService, service);
	assert.throws(() => services.createInstance(InlineCompletionsController, editorFor(model, selections), viewport, model, providers, undefined, (error: unknown) => { throw error; }), /Unknown service/);
	services.registerInstance(ILanguageFeatureDebounceService, new LanguageFeatureDebounceService());
	using configurations = createTestLanguageConfigurationService();
	services.registerInstance(ILanguageConfigurationService, configurations);
	using controller = services.createInstance(InlineCompletionsController, editorFor(model, selections), viewport, model, providers, undefined, (error: unknown) => { throw error; });

	await controller.trigger();
	await flushPromises();
	controller.accept();
	assert.equal(telemetry.length, 1);
	const lifetime = telemetry[0]!.data as { eventName: string; data: { accepted: boolean; durationMs: number; }; };
	assert.equal(lifetime.eventName, 'inlineCompletion.endOfLife');
	assert.deepEqual(Object.keys(lifetime.data).sort(), ['accepted', 'durationMs']);
	assert.equal(lifetime.data.accepted, true);
	assert.ok(lifetime.data.durationMs >= 0);
	assert.equal(model.getText(), 'const name = value');
	assert.deepEqual(selections.getSelection().getPosition(), new Position(1, 19));
	selections.context.model.undo();
	assert.equal(model.getText(), 'name = ');
	dom.window.close();
});

test('InlineCompletionsService owns snooze state and change events', () => {
	using service = new InlineCompletionsService();
	const changes: boolean[] = [];
	using listener = service.onDidChangeIsSnoozing(value => changes.push(value));
	service.snooze(10_000);
	assert.equal(service.isSnoozing(), true);
	assert.ok(service.snoozeTimeLeft > 0);
	service.snooze(10_000);
	assert.deepEqual(changes, [true]);
	service.cancelSnooze();
	assert.equal(service.isSnoozing(), false);
	assert.deepEqual(changes, [true, false]);
	assert.throws(() => service.setSnoozeDuration(-1), /non-negative/);
	assert.throws(() => service.reportNewCompletion(''), /non-empty string/);
});

class FixedTextMeasurer implements TextMeasurer {
	readonly horizontalPadding = 24;
	readonly contentLeftPadding = 12;

	refresh(): boolean {
		return false;
	}

	measureLineWidth(text: string): number {
		return text.length * 10;
	}
}

async function flushPromises(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
}

function editorFor(model: TextModel, selections: CursorsController): ICodeEditor {
	return {
		onDidChangeConfiguration: Event.None,
		getOption: (id: EditorOption) => Object.values(EditorOptions).find(option => option.id === id)!.defaultValue,
		onKeyDown: Event.None,
		onDidPaste: Event.None,
		createDecorationsCollection: (decorations: IModelDeltaDecoration[]) => {
			const ids = model.deltaDecorations([], decorations);
			return { clear: () => model.deltaDecorations(ids, []) };
		},
		onDidType: Event.None,
		onDidCompositionStart: Event.None,
		onDidCompositionEnd: Event.None,
		onDidBlurEditorText: Event.None,
		onDidChangeCursorSelection: (listener: (event: ICursorSelectionChangedEvent) => void) => {
			let previous = selections.getSelections();
			return selections.onDidChange(change => {
				const [primary, ...secondary] = change.selections;
				const oldSelections = previous;
				previous = [...change.selections];
				listener({
					selection: primary!,
					secondarySelections: secondary,
					modelVersionId: change.modelVersion,
					oldSelections: [...oldSelections],
					oldModelVersionId: change.modelVersion,
					source: 'test',
					reason: change.reason,
				});
			});
		},
		getModel: () => model,
		getContribution: () => null,
		getSelection: () => selections.getSelection(),
		getSelections: () => selections.getSelections(),
		pushUndoStop: () => { model.pushStackElement(); return true; },
		executeEdits: (source: TextModelEditSource, edits: IIdentifiedSingleEditOperation[], compute: ICursorStateComputer) => {
			const after = model.pushEditOperations(selections.getSelections(), edits, compute, undefined, source);
			if (after) selections.setSelections(after);
			return true;
		},
	} as unknown as ICodeEditor;
}

const codeFeatures = registerTestCodeEditorFeatures();
afterCodeFeatures(() => codeFeatures.dispose());
