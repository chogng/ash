import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ArtifactPresentation } from '../../browser/artifactPresentation.js';

test('Artifact presentation preserves background state and focus across repeated opens and pane switches', () => {
	const { window } = new JSDOM('<body><button>Play</button><aside></aside><main></main></body>');
	using cleanup = toDisposable(() => window.close());
	const { document } = window;
	window.HTMLElement.prototype.scrollTo = () => { };
	const play = document.querySelector('button')!;
	const aside = document.querySelector('aside')!;
	const main = document.querySelector('main')!;
	aside.inert = true;
	using presentation = new ArtifactPresentation(document, { className: 'presentation', label: 'Presentation' });
	const changes: boolean[] = [];
	using listener = presentation.onDidChangeOpen(open => changes.push(open));
	document.body.append(presentation.domNode);
	play.focus();
	presentation.open(document.body.children);
	presentation.open(document.body.children);
	assert.equal(document.activeElement, presentation.domNode);
	assert.ok(!presentation.domNode.inert && main.inert && play.inert);
	presentation.setVisible(false);
	assert.ok(presentation.isOpen && presentation.domNode.hidden);
	presentation.setVisible(true);
	assert.ok(presentation.isOpen && !presentation.domNode.hidden);
	const handled = new window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
	handled.preventDefault();
	presentation.domNode.dispatchEvent(handled);
	assert.equal(presentation.isOpen, true);
	presentation.domNode.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
	presentation.close();
	assert.deepEqual(changes, [true, false]);
	assert.ok(!main.inert && !play.inert && aside.inert);
	assert.equal(document.activeElement, play);
});

test('Artifact presentation releases only its own background and full screen without stealing focus on disposal', () => {
	const { window } = new JSDOM('<body><button>Other pane</button><main></main></body>');
	using cleanup = toDisposable(() => window.close());
	const { document } = window;
	const other = document.querySelector('button')!;
	const main = document.querySelector('main')!;
	Object.defineProperty(document, 'fullscreenElement', { value: other });
	let exits = 0;
	document.exitFullscreen = async () => { exits++; };
	let focused = 0;
	const presentation = new ArtifactPresentation(document, { className: 'presentation', label: 'Presentation', focusEditor: () => focused++ });
	document.body.append(presentation.domNode);
	presentation.open([main]);
	presentation.setVisible(false);
	other.focus();
	presentation.close();
	presentation.open([main]);
	presentation.dispose();
	assert.equal(document.activeElement, other);
	assert.equal(focused, 0);
	assert.equal(exits, 0);
	assert.equal(main.inert, false);
	assert.equal(presentation.domNode.isConnected, false);
});

test('Artifact presentation releases a late full-screen request after the live player is closed', async () => {
	const { window } = new JSDOM('<body><main><button>Player</button></main><button>Other editor</button></body>');
	using cleanup = toDisposable(() => window.close());
	const { document } = window;
	const host = document.querySelector('main')!;
	const stage = host.querySelector('button')!;
	const other = document.querySelector('body > button') as HTMLButtonElement;
	const entered = new DeferredPromise<void>();
	const exited = new DeferredPromise<void>();
	let fullscreen: Element | null = null;
	Object.defineProperties(document, {
		fullscreenEnabled: { value: true },
		fullscreenElement: { get: () => fullscreen },
	});
	host.requestFullscreen = async () => {
		await entered.p;
		fullscreen = host;
		host.dispatchEvent(new window.Event('fullscreenchange'));
	};
	document.exitFullscreen = async () => {
		fullscreen = null;
		host.dispatchEvent(new window.Event('fullscreenchange'));
		await exited.complete();
	};
	const presentation = new ArtifactPresentation(document, { host, focusTarget: stage, fullscreenOnOpen: true });
	presentation.open();
	assert.equal(document.activeElement, stage);
	presentation.close(false);
	other.focus();
	await entered.complete();
	await exited.p;
	assert.equal(fullscreen, null);
	assert.equal(document.activeElement, other);
	assert.equal(presentation.isOpen, false);
	presentation.dispose();
	assert.ok(host.isConnected && !host.hidden);
});
