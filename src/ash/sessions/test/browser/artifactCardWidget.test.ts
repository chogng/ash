import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { DeferredPromise } from '../../../base/common/async.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { observableValue } from '../../../base/common/observable.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { ArtifactCardWidget, type ArtifactCardWidgetOptions } from '../../contrib/artifact/browser/artifactCardWidget.js';
import type { ArtifactCard } from '../../contrib/artifact/browser/artifactWorkspaceRegistry.js';

const deck: ArtifactCard = {
	title: 'Garden', kind: 'slides', detail: 'Slides', workspaceKey: 'canvas:garden',
	command: { id: 'open', args: [] },
};

test('Artifact card opens and describes an entry outside the library without a preview or menu', () => {
	const dom = new JSDOM();
	using window = toDisposable(() => dom.window.close());
	using services = new InstantiationService();
	const { body } = dom.window.document;
	let opened = 0;
	using widget = services.createInstance(ArtifactCardWidget, body, { ...deck, folder: 'Ideas' }, { onOpen: () => opened++ });
	const button = body.querySelector('button')!;
	assert.equal(button.getAttribute('aria-label'), 'Garden, Slides');
	const date = body.querySelector('time')!;
	assert.equal(button.getAttribute('aria-describedby'), date.id);
	assert.equal(date.textContent, 'Ideas · Date unavailable');
	assert.ok(button.querySelector('[data-artifact-kind="slides"] .ash-artifact-kind-icon'));
	widget.focus();
	assert.equal(widget.focusedPart, 'card');
	button.click();
	assert.equal(opened, 1);
	widget.dispose();
	assert.equal(body.childElementCount, 0);
	button.click();
	assert.equal(opened, 1);
});

test('Artifact card keeps an in-flight preview when the file date arrives', async () => {
	const dom = new JSDOM();
	using window = toDisposable(() => dom.window.close());
	using services = new InstantiationService();
	const { document } = dom.window;
	const pending = new DeferredPromise<Element>();
	const requests: AbortSignal[] = [];
	const card: ArtifactCard = {
		...deck, createPreview(_owner, signal) {
			requests.push(signal);
			return pending.p;
		},
	};
	using widget = services.createInstance(ArtifactCardWidget, document.body, card, {
		onOpen: assert.fail,
		observe: (_, listener) => { listener(true); return toDisposable(() => { }); },
	} satisfies ArtifactCardWidgetOptions);
	const date = widget.button.querySelector('time')!;
	assert.equal(date.textContent, 'Date unavailable');
	assert.equal(requests.length, 1);
	const modifiedAt = Date.now();
	assert.ok(widget.tryUpdate({ ...card, modifiedAt }, true));
	assert.equal(date.dateTime, new Date(modifiedAt).toISOString());
	assert.equal(date.textContent, 'Just now');
	assert.equal(requests.length, 1);
	assert.equal(requests[0].aborted, false);
	const image = document.createElement('img');
	await pending.complete(image);
	assert.equal(widget.preview?.content, image);
	assert.equal(widget.tryUpdate({ ...card, title: 'Renamed' }, true), false);
});

test('Artifact card drops stale previews and releases visible work on disposal', async () => {
	const dom = new JSDOM();
	using window = toDisposable(() => dom.window.close());
	using services = new InstantiationService();
	const { document } = dom.window;
	const previewVersion = observableValue('deck', 1);
	const pending = new DeferredPromise<Element>();
	const requests: AbortSignal[] = [];
	let setVisible!: (visible: boolean) => void;
	let observing = false;
	using widget = services.createInstance(ArtifactCardWidget, document.body, {
		...deck, previewVersion,
		createPreview(owner, signal) {
			requests.push(signal);
			return requests.length === 1 ? pending.p : owner.createElement('img');
		},
	} satisfies ArtifactCard, {
		onOpen: assert.fail,
		observe: (_, listener) => {
			observing = true;
			setVisible = listener;
			return toDisposable(() => { observing = false; });
		},
	} satisfies ArtifactCardWidgetOptions);
	assert.equal(requests.length, 0);
	setVisible(true);
	previewVersion.set(2);
	assert.ok(requests[0]!.aborted);
	await pending.complete(document.createElement('span'));
	assert.ok(document.body.querySelector('.ash-library-cover > img'));
	setVisible(false);
	assert.equal(widget.preview, undefined);
	assert.ok(requests[1]!.aborted);
	previewVersion.set(3);
	assert.equal(requests.length, 2);
	setVisible(true);
	widget.dispose();
	assert.ok(requests[2]!.aborted);
	assert.equal(observing, false);
});
