import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { setup, suite, teardown, test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import type { CancellationToken } from '../../../../../base/common/cancellation.js';
import { GitHubError, GitHubErrorCode, type GitHubLabel, type GitHubRepository } from '../../../../../platform/github/common/githubService.js';
import { SymphonyLabelPicker } from '../../browser/symphonyLabelPicker.js';

suite('Symphony repository labels', () => {
	let dom: JSDOM;
	let form: HTMLFormElement;
	const label = (name: string): GitHubLabel => ({ name, color: '123456' });
	const checkbox = (name: string) => Array.from(form.querySelectorAll('label')).find(item => item.textContent === name)?.querySelector('input');
	setup(() => {
		dom = new JSDOM('<form></form>');
		form = dom.window.document.querySelector('form')!;
	});
	teardown(() => dom.window.close());

	test('fetches the full repository catalog before a pull and searches beyond the first page', async () => {
		const calls: GitHubRepository[] = [];
		const loaded = new DeferredPromise<void>();
		const github = {
			listLabels: async (repository: GitHubRepository) => {
				calls.push(repository);
				return [...Array.from({ length: 100 }, (_, i) => label('tag-' + i)), label('No issues yet')];
			},
		};
		using picker = new SymphonyLabelPicker(form, github, true, undefined, () => {
			if (checkbox('tag-0')) void loaded.complete();
		});
		picker.setRepository('org/one');
		assert.equal(picker.valid, false);
		await loaded.p;
		assert.deepEqual(calls, [{ host: 'github.com', owner: 'org', name: 'one' }]);
		assert.equal(picker.valid, false);
		assert.equal(checkbox('No issues yet'), undefined);
		Array.from(form.querySelectorAll('button')).find(button => button.textContent === 'Show more labels')!.click();
		assert.ok(checkbox('No issues yet'));
		checkbox('tag-0')!.click();
		const search = form.querySelector<HTMLInputElement>('input[type=search]')!;
		assert.ok(search.closest('.ash-input-box-filter'));
		search.value = 'ISSUES';
		search.dispatchEvent(new dom.window.Event('input'));
		checkbox('No issues yet')!.click();
		assert.equal(picker.valid, true);
		assert.deepEqual(picker.value, ['tag-0', 'No issues yet']);
		checkbox('All open issues')!.click();
		assert.deepEqual(picker.value, []);
		assert.equal(picker.valid, true);
		picker.setRepository('org/two');
		assert.equal(picker.valid, false);
		assert.equal(checkbox('No issues yet'), undefined);
	});

	test('an empty repository catalog requires an explicit choice to pull all open issues', async () => {
		const loaded = new DeferredPromise<void>();
		using picker = new SymphonyLabelPicker(form, { listLabels: async () => [] }, false, undefined, () => {
			if (form.textContent?.includes('This repository has no labels')) void loaded.complete();
		});
		picker.setRepository('org/empty');
		form.querySelector('button')!.click();
		await loaded.p;
		assert.equal(picker.valid, false);
		checkbox('All open issues')!.click();
		assert.equal(picker.valid, true);
		assert.deepEqual(picker.value, []);
	});

	for (const [code, reason] of [
		[GitHubErrorCode.RateLimited, /rate limit/],
		[GitHubErrorCode.TimedOut, /timed out/],
		[GitHubErrorCode.PermissionDenied, /denied read access/],
		[GitHubErrorCode.NotFound, /not found.*private repository/],
		[GitHubErrorCode.AuthenticationRequired, /Sign in to GitHub/],
		[GitHubErrorCode.Unavailable, /network/],
		[GitHubErrorCode.InvalidInput, /repository owner or name is invalid/],
		[GitHubErrorCode.Conflict, /repository changed/],
		[GitHubErrorCode.OperationFailed, /valid label list/],
	] as const) {
		test('explains ' + code + ' and keeps the saved filter on retry', async () => {
			const failed = new DeferredPromise<void>();
			const loaded = new DeferredPromise<void>();
			const github = {
				listLabels: async () => {
					if (!failed.isSettled) throw new GitHubError(code);
					return [label('saved'), label('new')];
				},
			};
			using picker = new SymphonyLabelPicker(form, github, false, ['saved'], () => {
				if (form.textContent?.includes('Could not fetch labels')) void failed.complete();
				if (checkbox('new')) void loaded.complete();
			});
			picker.setRepository('org/one');
			const fetch = form.querySelector('button')!;
			const status = form.querySelector('[role=status]')!;
			fetch.click();
			await failed.p;
			assert.match(status.textContent!, reason);
			assert.deepEqual(picker.value, ['saved']);
			fetch.click();
			await loaded.p;
			assert.doesNotMatch(status.textContent!, /Could not fetch labels/);
			assert.equal(picker.dirty, false);
			assert.equal(picker.valid, true);
		});
	}

	test('manual fetch cancels stale reads and failure never opts into pulling everything', async () => {
		const pending = new DeferredPromise<GitHubLabel[]>();
		const requests: CancellationToken[] = [];
		const github = {
			listLabels: (repository: GitHubRepository, token?: CancellationToken) => {
				requests.push(token!);
				return repository.name === 'one' ? pending.p : Promise.reject(new Error('offline'));
			},
		};
		const failed = new DeferredPromise<void>();
		using picker = new SymphonyLabelPicker(form, github, false, undefined, () => {
			if (form.textContent?.includes('Could not fetch labels')) void failed.complete();
		});
		picker.setRepository('org/one');
		assert.equal(requests.length, 0);
		form.querySelector('button')!.click();
		picker.setRepository('org/two');
		assert.equal(requests[0].isCancellationRequested, true);
		form.querySelector('button')!.click();
		await failed.p;
		assert.equal(form.querySelector('[role=status]')?.textContent, 'Could not fetch labels. Try again.');
		await pending.complete([label('old')]);
		assert.equal(checkbox('old'), undefined);
		assert.equal(picker.valid, false);
		assert.equal(checkbox('All open issues')!.checked, false);
	});

	test('turning off automatic fetch preserves saved label names until explicitly changed', () => {
		using picker = new SymphonyLabelPicker(form, { listLabels: async () => assert.fail() }, false, ['saved'], () => { });
		picker.setRepository('org/one');
		assert.equal(checkbox('saved')!.checked, true);
		assert.deepEqual(picker.value, ['saved']);
		assert.equal(picker.dirty, false);
		assert.equal(picker.valid, true);
		checkbox('saved')!.click();
		assert.equal(picker.dirty, true);
		assert.equal(picker.valid, false);
	});

	test('a deleted label cannot silently broaden a saved filter', async () => {
		const loaded = new DeferredPromise<void>();
		const missing = 'old (unavailable, uncheck to remove)';
		using picker = new SymphonyLabelPicker(form, { listLabels: async () => [label('docs')] }, true, ['old', 'docs'], () => {
			if (checkbox(missing)) void loaded.complete();
		});
		picker.setRepository('org/one');
		await loaded.p;
		assert.equal(picker.valid, false);
		assert.equal(picker.dirty, false);
		checkbox(missing)!.click();
		assert.equal(picker.valid, true);
		assert.deepEqual(picker.value, ['docs']);
	});
});
