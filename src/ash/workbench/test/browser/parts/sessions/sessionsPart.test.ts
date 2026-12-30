import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import type { IDimension } from '../../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { SessionsPart } from '../../../../browser/parts/sessions/sessionsPart.js';
import { type ISessionsPartContent, type ISessionsPartContentHost, SessionsPartContentRegistry } from '../../../../browser/parts/sessions/sessionsPartContent.js';
import { createTestComponentServices } from '../../../common/testEditorServices.js';

ensureNoDisposablesAreLeakedInTestSuite();

class RecordingContent extends Disposable implements ISessionsPartContent {
	readonly calls: string[] = [];
	area?: HTMLElement;

	constructor(readonly host: ISessionsPartContentHost, @IInstantiationService readonly scope: IInstantiationService) {
		super();
		this._register(toDisposable(() => this.calls.push('dispose')));
	}

	render(area: HTMLElement): void { this.area = area; this.calls.push('render'); }
	layout(size: IDimension): void { this.calls.push(`layout ${size.width}x${size.height}`); }
	setVisible(visible: boolean): void { this.calls.push(`visible ${visible}`); }
	focus(): void { this.calls.push('focus'); }
}

class OtherContent extends RecordingContent { }

// Compile-time checks for the registration and construction boundaries.
function checkContentSignature(services: IInstantiationService, host: ISessionsPartContentHost): void {
	class ExtraArgument extends RecordingContent {
		constructor(host: ISessionsPartContentHost, _options: { visible: boolean; }, @IInstantiationService scope: IInstantiationService) {
			super(host, scope);
		}
	}
	// @ts-expect-error Only injected services may follow the host.
	SessionsPartContentRegistry.register({ id: 'extra', ctor: ExtraArgument });
	const { ctor } = SessionsPartContentRegistry.get('content')!;
	services.createInstance(ctor, host);
	// @ts-expect-error Content requires its host.
	services.createInstance(ctor);
	// @ts-expect-error The host must implement requestLayout.
	services.createInstance(ctor, {});
	// @ts-expect-error The scope supplies the services.
	services.createInstance(RecordingContent, host, services);
}

test('SessionsPart resolves the named content in its own scope and retains it after unregistering', () => {
	const { window } = new JSDOM('', { url: 'https://ash.test' });
	using browser = toDisposable(() => window.close());
	using services = createTestComponentServices(undefined, undefined, window.document);
	using scope = services.createChild();
	const container = window.document.body;
	const id = 'test.sessions.content';
	using registration = SessionsPartContentRegistry.register({ id, ctor: RecordingContent });
	using other = SessionsPartContentRegistry.register({ id: 'other', ctor: OtherContent });
	assert.throws(() => SessionsPartContentRegistry.register({ id, ctor: OtherContent }), /already registered/);
	using part = scope.createInstance(SessionsPart, container, id);
	const content = part.getContent(RecordingContent);
	assert.ok(content);
	assert.equal(content.host, part);
	assert.equal(content.area?.parentElement, part.domNode);
	assert.equal(content.scope, scope);
	assert.equal(part.getContent(OtherContent), undefined);

	registration.dispose();
	assert.equal(SessionsPartContentRegistry.get(id), undefined);
	assert.equal(SessionsPartContentRegistry.get('other')?.ctor, OtherContent);
	assert.throws(() => scope.createInstance(SessionsPart, container, id), /Unknown Sessions part content/);
	assert.equal(container.childElementCount, 1);
	part.layout({ width: 640, height: 480 });
	content.host.requestLayout();
	part.setVisible(false);
	part.setContentVisible(false);
	part.setVisible(true);
	assert.equal(content.calls.at(-1), 'visible false');
	part.setContentVisible(true);
	part.focus();
	part.dispose();
	assert.equal(container.childElementCount, 0);
	assert.deepEqual(content.calls, ['render', 'layout 640x480', 'layout 640x480', 'visible false', 'visible true', 'focus', 'dispose']);
});

test('SessionsPart releases content if rendering fails', () => {
	let disposed = false;
	class BrokenContent extends Disposable implements ISessionsPartContent {
		constructor(_host: ISessionsPartContentHost) {
			super();
			this._register(toDisposable(() => { disposed = true; }));
		}
		render(): never { throw new Error('Failed to render content'); }
		layout(): void { }
		setVisible(): void { }
		focus(): void { }
	}
	const id = 'test.sessions.broken';
	using registration = SessionsPartContentRegistry.register({ id, ctor: BrokenContent });
	const { window } = new JSDOM('', { url: 'https://ash.test' });
	using browser = toDisposable(() => window.close());
	using services = createTestComponentServices(undefined, undefined, window.document);
	assert.throws(() => services.createInstance(SessionsPart, window.document.body, id), /Failed to render content/);
	assert.equal(window.document.body.childElementCount, 0);
	assert.equal(disposed, true);
});
