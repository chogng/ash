import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { Event } from '../../../../../base/common/event.js';
import { observableValue, constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import type { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import type { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { NullLoggerService } from '../../../../../platform/log/common/log.js';
import { darkColorTheme } from '../../../../../platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { IsSessionsWindowContext } from '../../../../../workbench/common/contextkeys.js';
import { SessionDesktopEditor, SessionDesktopEditorInput } from '../../../../../workbench/contrib/sessions/browser/sessionPorts/sessionDesktopEditor.js';
import { SessionPortsService } from '../../../../../workbench/contrib/sessions/browser/sessionPorts/sessionPortsService.js';
import { SESSION_DESKTOP_ENABLED_SETTING, type ISessionPorts } from '../../../../../workbench/services/sessions/common/sessionPorts.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import '../../../../../workbench/contrib/sessions/browser/sessionPorts/sessionDesktop.contribution.js';

test('desktop resources preserve sandbox identity and reject restoration in the other window', () => {
	const session = URI.parse('ash-agent-session:/session/example?source=chat#one');
	const target = new SessionDesktopEditorInput({ session, portsId: 'environment' });
	const resource = URI.parse(target.resource.toString());
	const restored = SessionDesktopEditorInput.fromResource(resource, false);
	assert.equal(restored?.target?.session.toString(), session.toString());
	assert.equal(restored?.target?.portsId, 'environment');
	assert.equal(SessionDesktopEditorInput.fromResource(resource, true), undefined);
	assert.equal(SessionDesktopEditorInput.fromResource(SessionDesktopEditorInput.RESOURCE, false), undefined);
	assert.equal(SessionDesktopEditorInput.fromResource(resource.with({ fragment: '' }), false), undefined);
});

test('restoring Desktop never forwards a port and clearing the input stops following sessions', async () => {
	const ownerWindow = browserEnvironment.window as unknown as Window;
	using theme = new TestThemeService(darkColorTheme);
	const browser = new JSDOM('', { url: 'https://desktop.test' });
	using close = toDisposable(() => browser.window.close());
	using storage = new BrowserStorageService({ ownerWindow, workspaceId: 'desktop-test', backend: browser.window.localStorage, flushInterval: 0 });
	using keys = new ContextKeyService();
	IsSessionsWindowContext.bindTo(keys).set(true);
	using config = new InMemoryConfigurationService();
	await config.updateValue(SESSION_DESKTOP_ENABLED_SETTING, true);
	const current = observableValue<URI | undefined>('current', URI.parse('test:/one'));
	using ports = new SessionPortsService(current);
	let forwards = 0;
	const machine: ISessionPorts = {
		id: 'one', state: constObservable({ kind: 'loaded', ports: [] }), desktopSupport: constObservable('preview'),
		busy: constObservable(false), refresh() { },
		async forwardPort() { forwards++; return { kind: 'failed' }; },
		async stopForwardingPort() { return { kind: 'failed' }; },
	};
	using registration = ports.registerProvider({ getPorts: () => machine });
	using editor = new SessionDesktopEditor(theme, storage, keys, ports, new NullLoggerService(),
		{ isScreenReaderOptimized: () => false } as IAccessibilityService, {} as IAccessibleViewService,
		config, { _serviceBrand: undefined, sentiment: { hidden: false }, onDidChangeSentiment: Event.None });
	const parent = ownerWindow.document.createElement('div');
	editor.create(parent);
	await editor.setInput(new SessionDesktopEditorInput(), new AbortController().signal);
	const button = parent.querySelector<HTMLButtonElement>('button')!;
	assert.equal(button.hidden, false);
	assert.equal(button.disabled, false);
	assert.equal(forwards, 0);
	current.set(undefined, undefined);
	assert.equal(button.hidden, true);
	current.set(URI.parse('test:/two'), undefined);
	assert.equal(button.hidden, false);
	await config.updateValue(SESSION_DESKTOP_ENABLED_SETTING, false);
	assert.equal(button.hidden, true);
	editor.clearInput();
	await config.updateValue(SESSION_DESKTOP_ENABLED_SETTING, true);
	assert.equal(button.hidden, true);
	assert.equal(forwards, 0);
});
