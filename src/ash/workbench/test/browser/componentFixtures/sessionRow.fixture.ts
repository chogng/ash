import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { ObjectTree } from '../../../../base/browser/ui/tree/objectTree.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableValue } from '../../../../base/common/observable.js';
import { DomWidget } from '../../../../platform/domWidget/browser/domWidget.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createChatPillButton, chatPillsRowClassName } from '../../../browser/chatPills.js';
import { sidebarListStyles } from '../../../contrib/sessions/browser/parts/sidebar/sidebarStyles.js';
import { SessionListRowRenderer } from '../../../contrib/sessions/browser/views/sessionsListRenderers.js';
import { defineComponentFixture, defineThemedFixtureGroup } from './fixtureUtils.js';

class PreviewSessions {
	readonly rows = ['Review focus order in the session switcher and the command palette', 'Run unit tests'].map(title => ({
		title, draft: '', running: observableValue(title, true), attached: observableValue(title, false),
	}));
	readonly selected = observableValue('selected', this.rows[0]);
	readonly canStop = derived(reader => this.selected.read(reader).running.read(reader));
}

/** The host keeps drafts across view replacements. Only the selected row feeds the composer. */
class SessionSwitcher extends DomWidget {
	readonly element: HTMLElement;
	readonly input: InputBox<true>;

	constructor(doc: Document, model: PreviewSessions) {
		super();
		const list = h(doc, 'div', { className: 'ash-sessions-list', attributes: { 'data-mode': 'chat' } });
		const composer = h(doc, 'div');
		const actions = h(doc, 'div', { className: chatPillsRowClassName });
		this.element = h(doc, 'div', {}, list, composer, actions);
		Object.assign(this.element.style, { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 'var(--ash-spacing-size80)' });
		Object.assign(actions.style, { display: 'flex', gap: 'var(--ash-spacing-size40)' });
		this._register(toDisposable(() => this.element.remove()));
		const rows = model.rows.map(session => {
			const row = this._register(new SessionListRowRenderer(doc));
			row.setTitle(session.title, session.title);
			this._register(addDisposableListener(row.button, 'click', () => model.selected.set(session)));
			this._register(autorun(reader => {
				row.current = model.selected.read(reader) === session;
			}));
			this._register(autorun(reader => {
				const running = session.running.read(reader);
				const label = running ? 'Running' : 'Stopped';
				row.setStatus(running ? 'working' : 'idle');
				row.button.setAttribute('aria-label', session.title + ' · ' + label);
			}));
			return { element: row };
		});
		const tree = this._register(new ObjectTree<SessionListRowRenderer>(list, {
			ariaLabel: 'Sessions', styles: sidebarListStyles, sizing: 'fit-content', indent: 0, defaultIndent: 0,
			modelOptions: { identityProvider: { getId: row => row.title } },
			getHeight: () => 32,
			renderElement: row => row.element,
		}));
		tree.element.classList.add('ash-sessions-list-tree');
		tree.element.tabIndex = -1;
		tree.setChildren(rows);
		this._register(autorun(reader => tree.setSelection([model.selected.read(reader).title])));
		this.input = this._register(new InputBox(composer, {
			inputBoxStyles: defaultInputBoxStyles, ariaLabel: 'Message', placeholder: 'Write a follow-up', presentation: 'form', flexibleHeight: true, multiline: { sizing: 'auto' },
		}));
		this._register(this.input.onDidChange(text => { model.selected.get().draft = text; }));
		this._register(autorun(reader => { this.input.value = model.selected.read(reader).draft; }));
		const attach = this._register(createChatPillButton(actions, {
			label: 'Attach', presentation: 'secondary', icon: Lxicon.add,
			onClick: () => {
				const { attached } = model.selected.get();
				attached.set(!attached.get());
			},
		}));
		const stop = this._register(createChatPillButton(actions, {
			label: 'Stop', presentation: 'secondary', icon: Lxicon.stop, onClick: () => model.selected.get().running.set(false),
		}));
		this._register(autorun(reader => { stop.enabled = model.canStop.read(reader); }));
		this._register(autorun(reader => {
			const attached = model.selected.read(reader).attached.read(reader);
			attach.label = attached ? 'Remove notes.md' : 'Attach notes.md';
			attach.element.setAttribute('aria-pressed', String(attached));
		}));
	}
}

export default defineThemedFixtureGroup({ path: 'agent/' }, {
	SessionRow: defineComponentFixture({
		source: 'src/ash/workbench/contrib/sessions/browser/views/sessionsListRenderers.ts',
		description: 'Two real session rows share a multiline draft field. Switch sessions to restore unsent text and a sample attachment. Stop affects only the selected row.',
		keyboard: 'Tab to a session. Enter selects it. Message text belongs to the session.',
		render: ({ container, disposableStore }) => {
			const model = new PreviewSessions();
			const view = SessionSwitcher.createObservable(disposableStore, container.ownerDocument, model);
			let previous: SessionSwitcher | undefined;
			disposableStore.add(autorun(reader => {
				const next = view.read(reader);
				const old = previous?.input.inputElement;
				const selection = old && old === container.ownerDocument.activeElement ? [old.selectionStart, old.selectionEnd] : undefined;
				container.replaceChildren(next.element);
				if (selection) {
					next.input.focus({ preventScroll: true });
					next.input.inputElement.setSelectionRange(selection[0], selection[1]);
				}
				previous = next;
			}));
			return [container];
		},
	}),
});
