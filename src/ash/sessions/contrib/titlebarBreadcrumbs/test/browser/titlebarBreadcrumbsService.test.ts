import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { autorun, observableValue } from '../../../../../base/common/observable.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { TitlebarBreadcrumbsService, type BreadcrumbPath } from '../../browser/titlebarBreadcrumbsService.js';

suite('TitlebarBreadcrumbsService', () => {
	test('a custom view can cover a retained editor and release the trail on close', () => {
		using contexts = new ContextKeyService();
		const service = new TitlebarBreadcrumbsService(contexts);
		const provider = (label: string) => ({
			when: ContextKeyExpr.has(label),
			root: { label, run: () => { } },
			path: observableValue<BreadcrumbPath | undefined>(label, undefined),
		});
		const projects = provider('projects');
		const scheduled = provider('scheduled');
		const seen: (string | undefined)[] = [];
		using watch = autorun(reader => {
			seen.push(service.activeProvider.read(reader)?.path.read(reader)?.current);
		});
		using projectRegistration = service.registerProvider(projects);
		contexts.setContext('projects', true);
		projects.path.set({ id: '1', current: 'Project' }, undefined);
		{
			using taskRegistration = service.registerProvider(scheduled);
			scheduled.path.set({ id: '1', current: 'Task' }, undefined);
			contexts.setContext('scheduled', true);
			projects.path.set({ id: '1', current: 'Updated project' }, undefined);
			scheduled.path.set({ id: '1', current: 'Updated task' }, undefined);
		}
		contexts.setContext('projects', false);
		contexts.setContext('projects', true);
		projects.path.set(undefined, undefined);
		assert.deepEqual(seen, [undefined, 'Project', 'Task', 'Updated task', 'Updated project', undefined, 'Updated project', undefined]);
	});
});
