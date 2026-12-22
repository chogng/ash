import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IAgentModelsService, type AgentModelDefaults } from '../../../../../platform/models/common/agentModels.js';
import { ILanguageModelsService } from '../../../chat/common/languageModels.js';
import { AgentTaskModelSettingsModel } from '../../../chat/browser/agentTaskModelSettingsModel.js';
import type { ManagementFormField } from '../../../../services/management/common/managementForms.js';
import { formatNlsMessage, resetNlsResolver, setNlsResolver } from '../../../../../nls.js';
import { productLanguagePackCatalogs } from '../../../../services/localization/common/localizationCatalogs.js';

function modelSelector(model: AgentTaskModelSettingsModel): Extract<ManagementFormField, { kind: 'select' | 'menu'; }> {
	const field = model.fields.find(field => field.kind === 'select' || field.kind === 'menu');
	assert.ok(field?.kind === 'select' || field?.kind === 'menu');
	return field;
}

for (const kind of ['codeReviewModel', 'commitMessageModel', 'lightweightModel', 'threadTitleModel', 'threadRecapModel'] as const) {
	test(`${kind} offers text models and retains a saved retiring model`, async () => {
		using resources = new DisposableStore();
		const changes = resources.add(new Emitter<void>());
		const saved = { provider: 'fixture', model: 'saved' };
		const manual = { provider: 'fixture', model: 'manual' };
		const other = { provider: 'fixture', model: 'other' };
		let retired = false;
		const snapshot: AgentModelDefaults = { revision: 1, model: null, reasoningEffort: null, codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, [kind]: saved };
		const model = resources.add(new AgentTaskModelSettingsModel(kind,
			{ readDefaults: async () => snapshot } as IAgentModelsService,
			{
				onDidChangeModels: changes.event, isModelVisible: () => true,
				listModelCatalog: async () => [
					{ model: saved, displayName: 'Saved', retirement: {} },
					{ model: manual, displayName: 'Manual', discovered: false, retirement: retired ? {} : undefined },
					{ model: other, displayName: 'Other', inputModalities: ['audio'] },
				],
			} as unknown as ILanguageModelsService));
		const selector = () => modelSelector(model);
		const ready = () => new Promise<void>(resolve => {
			const listener = resources.add(model.onDidChange(() => { if (selector().enabled) { listener.dispose(); resolve(); } }));
		});
		let loaded = ready(); model.setVisible(true); await loaded;
		assert.deepEqual(selector().options.flatMap(option => 'label' in option ? [option.label] : []), [kind === 'lightweightModel' || kind === 'threadTitleModel' || kind === 'threadRecapModel' ? 'Automatic' : kind === 'codeReviewModel' ? 'Follow Current Model' : 'Inherit session model', 'Manual', 'Saved']);
		const current = selector().options.find(option => 'label' in option && option.label === 'Saved');
		assert.ok(current && 'value' in current);
		assert.equal(selector().value, current.value);
		retired = true;
		loaded = ready(); changes.fire(); await loaded;
		assert.equal(selector().options.some(option => 'label' in option && option.label === 'Manual'), false);
		assert.equal(selector().value, current.value);
	});
}

for (const kind of ['codeReviewModel', 'commitMessageModel', 'lightweightModel', 'threadTitleModel', 'threadRecapModel'] as const) {
	test(`${kind} saves immediately, restores on reopen and clears without changing other defaults`, async () => {
		using resources = new DisposableStore();
		const services = resources.add(new InstantiationService());
		const chat = { provider: 'openai', model: 'chat' };
		const review = { provider: 'anthropic', model: 'review' };
		let snapshot: AgentModelDefaults = { revision: 1, model: chat, reasoningEffort: null, codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false };
		const writes: unknown[] = [];
		let reject = false;
		const changes = resources.add(new Emitter<void>());
		services.registerInstance(IAgentModelsService, {
			readDefaults: async () => snapshot,
			configureDefaults: async (update, expectedRevision) => {
				assert.equal(expectedRevision, snapshot.revision);
				if (reject) { throw new Error('controlled rejection'); }
				writes.push(update);
				snapshot = { ...snapshot, ...update, revision: snapshot.revision + 1 };
			},
		} as IAgentModelsService);
		services.registerInstance(ILanguageModelsService, {
			onDidChangeModels: changes.event, isModelVisible: () => true,
			listModelCatalog: async () => [{
				model: review, displayName: 'Review fixture',
				defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ effort: 'low' }, { effort: 'high', description: 'Deep review' }],
			}],
		} as unknown as ILanguageModelsService);
		const model = resources.add(services.createInstance(AgentTaskModelSettingsModel, kind));
		const selector = () => modelSelector(model);
		const settled = () => new Promise<void>(resolve => {
			const listener = resources.add(model.onDidChange(() => {
				if (selector().enabled) { listener.dispose(); resolve(); }
			}));
		});
		let pending = settled();
		model.setVisible(true);
		await pending;
		assert.equal(selector().value, '');
		const modelOption = selector().options.find(option => 'label' in option && option.label === 'Review fixture');
		assert.ok(modelOption);
		const high = 'options' in modelOption ? modelOption.options.find(option => 'label' in option && option.label === 'High') : modelOption;
		assert.ok(high && 'value' in high);
		const expected = kind === 'commitMessageModel' ? review : { ...review, reasoningEffort: 'high' };
		if (kind !== 'commitMessageModel') {
			assert.ok('options' in modelOption);
			assert.ok('labelDescription' in high);
			assert.equal(high.labelDescription, 'Deep review');
			assert.equal(modelOption.labelDescription, kind === 'codeReviewModel' ? 'High' : 'Low');
			const defaultOption = modelOption.options.find(option => 'label' in option && option.label === modelOption.labelDescription);
			assert.ok(defaultOption && 'value' in defaultOption);
			assert.equal(modelOption.selectedValue, defaultOption.value);
		}
		// A different settings section has saved since this selector loaded.
		snapshot = { ...snapshot, revision: snapshot.revision + 1 };
		pending = settled();
		selector().setValue(high.value);
		await pending;
		assert.equal(selector().value, high.value);
		assert.deepEqual(writes, [{ [kind]: expected }]);
		assert.deepEqual(snapshot.model, chat);
		assert.equal(snapshot[kind === 'codeReviewModel' ? 'commitMessageModel' : 'codeReviewModel'], null);
		model.setVisible(false);
		pending = settled(); model.setVisible(true); await pending;
		assert.equal(selector().value, high.value);
		const restored = selector();
		assert.equal(restored.kind, 'menu');
		if (kind !== 'commitMessageModel') {
			assert.equal(restored.valueDescription, 'High');
			const submenu = restored.options.find(option => 'options' in option);
			assert.ok(submenu && 'options' in submenu);
			assert.equal(submenu.selectedValue, high.value);
		}
		reject = true;
		pending = settled(); selector().setValue(''); await pending;
		assert.equal(selector().value, high.value);
		assert.ok(model.fields.some(field => field.kind === 'status' && field.text.includes('controlled rejection')));
		reject = false;
		pending = settled(); selector().setValue(''); await pending;
		assert.equal(selector().value, '');
		assert.deepEqual(snapshot.model, chat);
		assert.equal(snapshot[kind === 'codeReviewModel' ? 'commitMessageModel' : 'codeReviewModel'], null);
		assert.deepEqual(writes, [{ [kind]: expected }, { [kind]: null }]);
		if (kind === 'threadRecapModel') {
			const toggle = () => model.fields.find(field => field.kind === 'boolean') as Extract<ManagementFormField, { kind: 'boolean'; }>;
			assert.equal(toggle().value, false);
			pending = settled(); toggle().setValue(true); await pending;
			assert.equal(toggle().value, true);
			assert.deepEqual(writes.at(-1), { threadRecapEnabled: true });
		}
		if (kind === 'commitMessageModel') {
			const toggle = () => model.fields.find(field => field.kind === 'boolean') as Extract<ManagementFormField, { kind: 'boolean'; }>;
			pending = settled(); selector().setValue(high.value); await pending;
			pending = settled(); toggle().setValue(true); await pending;
			assert.equal(toggle().value, true);
			pending = settled(); toggle().setValue(false); await pending;
			assert.equal(toggle().value, false);
			assert.equal(selector().value, high.value);
			assert.deepEqual(writes.slice(-2), [{ commitMessageEnabled: true }, { commitMessageEnabled: false }]);
		}
	});
}

test('Task model labels and help use Chinese localization', () => {
	const catalog = productLanguagePackCatalogs.find(item => item.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(catalog.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using model = new AgentTaskModelSettingsModel('codeReviewModel', {} as IAgentModelsService, { onDidChangeModels: Event.None } as ILanguageModelsService);
		assert.equal(model.title, '代码审查');
		const selector = modelSelector(model);
		assert.equal(selector.kind, 'menu');
		assert.equal(selector.valueLabel, '跟随当前模型');
		using commit = new AgentTaskModelSettingsModel('commitMessageModel', {} as IAgentModelsService, { onDidChangeModels: Event.None } as ILanguageModelsService);
		assert.equal(commit.title, '提交');
		assert.ok(commit.description.includes('授权'));
		assert.ok(commit.help.startsWith('提交信息设置'));
		const commitSelector = modelSelector(commit);
		assert.equal(commitSelector.kind, 'menu');
		assert.equal(commitSelector.valueLabel, '继承会话模型');
		assert.equal(commit.fields[0].kind, 'boolean');
		using lightweight = new AgentTaskModelSettingsModel('lightweightModel', {} as IAgentModelsService, { onDidChangeModels: Event.None } as ILanguageModelsService);
		assert.equal(lightweight.title, '轻量模型');
		assert.ok(lightweight.description.includes('活动标题'));
		const lightweightSelector = modelSelector(lightweight);
		assert.equal(lightweightSelector.kind, 'menu');
		assert.equal(lightweightSelector.valueLabel, '自动');
		using titles = new AgentTaskModelSettingsModel('threadTitleModel', {} as IAgentModelsService, { onDidChangeModels: Event.None } as ILanguageModelsService);
		assert.equal(titles.title, '会话标题');
		assert.ok(titles.help.startsWith('会话标题设置'));
		const titleSelector = modelSelector(titles);
		assert.equal(titleSelector.kind, 'menu');
		assert.equal(titleSelector.valueLabel, '自动');
		using recap = new AgentTaskModelSettingsModel('threadRecapModel', {} as IAgentModelsService, { onDidChangeModels: Event.None } as ILanguageModelsService);
		assert.equal(recap.title, '会话回顾');
		assert.ok(recap.help.startsWith('会话回顾设置'));
		assert.ok(recap.fields.some(field => field.kind === 'boolean' && field.label === '自动生成回顾'));
		const recapSelector = modelSelector(recap);
		assert.equal(recapSelector.kind, 'menu');
		assert.equal(recapSelector.valueLabel, '自动');
	} finally { resetNlsResolver(); }
});
