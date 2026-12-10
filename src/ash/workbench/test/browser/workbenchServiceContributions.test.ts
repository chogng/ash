import assert from 'node:assert/strict';
import { test } from 'mocha';
import { createServiceIdentifier } from '../../../platform/instantiation/common/instantiation.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { WorkbenchServiceContributionPhase, WorkbenchServiceContributionRegistry, type WorkbenchServiceContributionContext } from '../../browser/workbenchServiceContributions.js';

test('Workbench service contributions install by declared dependency topology', () => {
	const first = createServiceIdentifier<{ readonly value: string; }>('testFirst');
	const second = createServiceIdentifier<{ readonly value: string; }>('testSecond');
	const registry = new WorkbenchServiceContributionRegistry();
	const installed: string[] = [];
	registry.register({ service: second, dependencies: [first], install: context => { installed.push('second'); return { value: `${context.container.get(first).value}:second` }; } });
	registry.register({ service: first, dependencies: [], install: () => { installed.push('first'); return { value: 'first' }; } });
	const services = new InstantiationService();
	registry.install(context(services));
	assert.deepEqual(installed, ['first', 'second']);
	assert.equal(services.get(second).value, 'first:second');
});

test('Workbench service contributions reject duplicate and unresolved ownership', () => {
	const first = createServiceIdentifier<object>('testDuplicate');
	const missing = createServiceIdentifier<object>('testMissing');
	const registry = new WorkbenchServiceContributionRegistry();
	registry.register({ service: first, dependencies: [missing], install: () => ({}) });
	assert.throws(() => registry.register({ service: first, dependencies: [], install: () => ({}) }), /more than once/u);
	assert.throws(() => registry.install(context(new InstantiationService())), /missing or cyclic dependencies.*testDuplicate.*testMissing/u);
});

test('Workbench installs extension activation services before restoration services', () => {
	const early = createServiceIdentifier<object>('testBeforeExtensionActivation');
	const late = createServiceIdentifier<object>('testBeforeRestore');
	const registry = new WorkbenchServiceContributionRegistry();
	registry.register({ service: late, dependencies: [early], install: ({ container }) => container.get(early) });
	registry.register({ service: early, dependencies: [], install: () => ({}) }, WorkbenchServiceContributionPhase.BeforeExtensionActivation);
	using services = new InstantiationService();
	registry.install(context(services), WorkbenchServiceContributionPhase.BeforeExtensionActivation);
	assert.ok(services.has(early));
	assert.equal(services.has(late), false);
	registry.install(context(services));
	assert.equal(services.get(late), services.get(early));
});

function context(container: InstantiationService): WorkbenchServiceContributionContext {
	return { container, register: value => value, blockRestorationUntil: () => undefined };
}
