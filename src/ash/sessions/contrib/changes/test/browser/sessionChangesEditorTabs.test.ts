import { createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import '../../../../../editor/test/browser/testEditorDom.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { IEditorGroupView } from '../../../../../workbench/browser/parts/editor/editor.js';
import type { IResourceEditorInput } from '../../../../../workbench/common/editor.js';
import type { SessionsViewSelection } from '../../../../../workbench/services/sessions/browser/visibleSessions.js';
import { retargetSessionChangesEditors, SessionChangesEditorInput } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';

suite('Retained Changes tabs', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('empty sessions do not create Files or Changes tabs in either editor presentation', async () => {
		using fixture = new TabsFixture();
		await fixture.retarget();
		await fixture.retarget();
		assert.deepEqual(fixture.documents.inputs, []);
		assert.deepEqual(fixture.pages.inputs.map(input => input.resource.scheme), ['ash-trace']);
	});

	test('retains documents and product pages without creating a Files navigation tab', async () => {
		using fixture = new TabsFixture();
		const file = { resource: URI.file('/sample.ts'), label: 'sample.ts' };
		fixture.documents.inputs.push(file);
		await fixture.retarget();
		assert.deepEqual(fixture.documents.inputs, [file]);
		assert.deepEqual(fixture.pages.inputs.map(input => input.resource.scheme), ['ash-trace']);
	});

	test('retained Changes tabs still follow the selected Thread', async () => {
		using fixture = new TabsFixture();
		fixture.documents.inputs.push(new SessionChangesEditorInput(selection('outgoing')));
		await fixture.retarget();
		assert.equal(fixture.documents.inputs[0]?.resource.path, '/current');
		await fixture.retarget();
		assert.equal(fixture.documents.inputs.length, 1);
	});

	test('keeps a dedicated Changes group and removes the duplicate next to a document on restore', async () => {
		using fixture = new TabsFixture();
		const file = { resource: URI.file('/sample.ts') };
		const original = new SessionChangesEditorInput(fixture.selection, { kind: 'id', id: 'capture' });
		fixture.documents.inputs.push(file, new SessionChangesEditorInput(fixture.selection));
		fixture.review.inputs.push(original);
		assert.equal(await fixture.retarget(), true);
		assert.deepEqual(fixture.documents.inputs, [file]);
		assert.deepEqual(fixture.review.inputs, [original]);
	});

	test('retargeting two old Changes tabs retains only the one already on the selected thread', async () => {
		using fixture = new TabsFixture();
		const current = new SessionChangesEditorInput(fixture.selection);
		fixture.documents.inputs.push(new SessionChangesEditorInput(selection('old')));
		fixture.review.inputs.push(current);
		assert.equal(await fixture.retarget(), true);
		assert.deepEqual(fixture.documents.inputs, []);
		assert.deepEqual(fixture.review.inputs, [current]);
	});

	test('a session switch during replacement stops outgoing tab updates', async () => {
		using fixture = new TabsFixture();
		fixture.documents.inputs.push(new SessionChangesEditorInput(selection('outgoing')));
		const gate = new DeferredPromise<void>();
		fixture.replaceGate = gate.p;
		const outgoing = fixture.retarget();
		await fixture.replaceStarted.p;
		fixture.selection = selection('incoming');
		await gate.complete();
		assert.equal(await outgoing, false);
		await fixture.retarget();
		assert.equal(fixture.documents.inputs.filter(input => input.resource.scheme === 'ash-session-changes').length, 1);
		assert.equal(fixture.documents.inputs.find(input => input.resource.scheme === 'ash-session-changes')?.resource.path, '/incoming');
	});

	test('closing a target group during replacement does not recreate its tabs elsewhere', async () => {
		using fixture = new TabsFixture();
		fixture.documents.inputs.push(new SessionChangesEditorInput(selection('outgoing')));
		const gate = new DeferredPromise<void>();
		fixture.replaceGate = gate.p;
		const pending = fixture.retarget();
		await fixture.replaceStarted.p;
		fixture.groups = [fixture.pages];
		await gate.complete();
		assert.equal(await pending, false);
		assert.deepEqual(fixture.pages.inputs.map(input => input.resource.scheme), ['ash-trace']);
	});

	test('an in-flight replacement failure after disposal is ignored', async () => {
		using fixture = new TabsFixture();
		fixture.documents.inputs.push(new SessionChangesEditorInput(selection('outgoing')));
		const gate = new DeferredPromise<void>();
		fixture.replaceGate = gate.p;
		const pending = fixture.retarget();
		await fixture.replaceStarted.p;
		fixture.dispose();
		await gate.error(new Error('Editor group released'));
		assert.equal(await pending, false);
	});

	test('live replacement failures remain observable to the layout owner', async () => {
		using fixture = new TabsFixture();
		fixture.documents.inputs.push(new SessionChangesEditorInput(selection('outgoing')));
		fixture.replaceGate = Promise.reject(new Error('Replacement failed'));
		await assert.rejects(fixture.retarget(), /Replacement failed/);
	});
});

function selection(id: string): SessionsViewSelection {
	return { kind: 'session', active: { session: createSession({ sessionId: id, title: id, status: 'active', nextApprovalMode: 'manual', chats: [] }), threadId: id + '-thread' } };
}

class TabsFixture extends Disposable {
	public selection = selection('current');
	public readonly replaceStarted = new DeferredPromise<void>();
	public replaceGate: Promise<void> | undefined;
	public readonly documents = this.group(1);
	public readonly review = this.group(2);
	public readonly pages = this.group(3);
	public groups = [this.documents, this.review, this.pages];
	constructor() {
		super();
		this.pages.inputs.push({ resource: URI.parse('ash-trace:/retained'), label: 'Trace' });
	}
	public retarget(): Promise<boolean> {
		const selected = this.selection;
		return retargetSessionChangesEditors(selected, this.groups.filter(group => group !== this.pages) as unknown as IEditorGroupView[],
			group => !this.isDisposed && this.selection === selected && this.groups.some(candidate => candidate.id === group.id));
	}
	private group(id: number) {
		const inputs: IResourceEditorInput[] = [];
		return {
			id, inputs,
			closeEditor: async (input: IResourceEditorInput) => {
				inputs.splice(inputs.indexOf(input), 1);
				return true;
			},
			replaceEditor: async (input: IResourceEditorInput, replacement: IResourceEditorInput) => {
				if (!this.replaceStarted.isSettled) { await this.replaceStarted.complete(); }
				await this.replaceGate;
				inputs.splice(inputs.indexOf(input), 1, replacement);
			},
		} as Pick<IEditorGroupView, 'id' | 'replaceEditor' | 'closeEditor'> & { inputs: IResourceEditorInput[]; };
	}
}
