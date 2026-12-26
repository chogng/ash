import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { createLoadingSpinner } from '../../../../base/browser/ui/loadingSpinner/loadingSpinner.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableValue } from '../../../../base/common/observable.js';
import { DomWidget } from '../../../../platform/domWidget/browser/domWidget.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createChatPillButton, chatPillsRowClassName } from '../../../browser/chatPills.js';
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
		const list = h(doc, 'div', { className: 'ash-sessions-list' });
		const composer = h(doc, 'div');
		const actions = h(doc, 'div', { className: chatPillsRowClassName });
		this.element = h(doc, 'div', {}, list, composer, actions);
		Object.assign(this.element.style, { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 'var(--ash-spacing-size80)' });
		Object.assign(actions.style, { display: 'flex', gap: 'var(--ash-spacing-size40)' });
		this._register(toDisposable(() => this.element.remove()));
		for (const session of model.rows) {
			const spinner = createLoadingSpinner(doc);
			const row = this._register(new SessionListRowRenderer(doc, spinner));
			list.append(row.element);
			row.setTitle(session.title, session.title);
			this._register(addDisposableListener(row.button, 'click', () => model.selected.set(session)));
			this._register(autorun(reader => {
				const selected = model.selected.read(reader) === session;
				row.button.setAttribute('aria-pressed', String(selected));
				row.element.classList.toggle('selected', selected);
			}));
			this._register(autorun(reader => {
				spinner.hidden = !session.running.read(reader);
				row.button.setAttribute('aria-label', session.title + (spinner.hidden ? ' · Stopped' : ' · Running'));
			}));
		}
		this.input = this._register(new InputBox(composer, {
			inputBoxStyles: defaultInputBoxStyles, ariaLabel: 'Message', placeholder: 'Write a follow-up', flexibleHeight: true, multiline: { sizing: 'auto' },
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
