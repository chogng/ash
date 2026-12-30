import assert from 'node:assert/strict';
import { test } from 'mocha';
import { type BrandedService, createServiceIdentifier } from '../../../platform/instantiation/common/instantiation.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { WorkbenchServiceContributionRegistry, type WorkbenchServiceContributionContext } from './workbenchServiceContributions.js';

test('Workbench service contributions install by declared dependency topology', () => {
	const first = createServiceIdentifier<BrandedService & { readonly value: string; }>('testFirst');
	const second = createServiceIdentifier<BrandedService & { readonly value: string; }>('testSecond');
	const registry = new WorkbenchServiceContributionRegistry();
	const installed: string[] = [];
	registry.register({ service: second, dependencies: [first], install: context => { installed.push('second'); return { _serviceBrand: undefined, value: `${context.container.get(first).value}:second` }; } });
	registry.register({ service: first, dependencies: [], install: () => { installed.push('first'); return { _serviceBrand: undefined, value: 'first' }; } });
	const services = new InstantiationService();
	registry.install(context(services));
	assert.deepEqual(installed, ['first', 'second']);
	assert.equal(services.get(second).value, 'first:second');
});

test('Workbench service contributions reject duplicate and unresolved ownership', () => {
	const first = createServiceIdentifier<BrandedService>('testDuplicate');
	const missing = createServiceIdentifier<BrandedService>('testMissing');
	const registry = new WorkbenchServiceContributionRegistry();
	registry.register({ service: first, dependencies: [missing], install: () => ({ _serviceBrand: undefined }) });
	assert.throws(() => registry.register({ service: first, dependencies: [], install: () => ({ _serviceBrand: undefined }) }), /more than once/u);
	assert.throws(() => registry.install(context(new InstantiationService())), /missing or cyclic dependencies.*testDuplicate.*testMissing/u);
});

function context(container: InstantiationService): WorkbenchServiceContributionContext {
	return { container, register: value => value, blockRestorationUntil: () => undefined };
}
