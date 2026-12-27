import { Event as AshEvent } from '../../../common/event.js';
import { SplitView } from '../../../browser/ui/splitview/splitview.js';
import { bindSashFeedbackPresentation, Orientation } from '../../../browser/ui/sash/sash.js';

const params = new URLSearchParams(location.search);
const horizontal = params.get('orientation') === 'horizontal';
const handle = params.get('presentation') === 'handle';
const viewport = document.querySelector<HTMLElement>('#app')!;
const windowed = params.has('windowed');
const splitView = new SplitView<number>(viewport, {
	orientation: horizontal ? Orientation.HORIZONTAL : Orientation.VERTICAL,
	styles: { separatorBorder: 'rgb(18, 52, 86)' },
	getRenderRange: windowed ? () => {
		const start = viewport.scrollLeft >= 300 ? 1 : 0;
		return { start, end: start + 2 };
	} : undefined,
});
if (windowed) {
	viewport.style.width = '300px';
	viewport.style.overflow = 'auto';
	splitView.el.style.width = '600px';
	splitView.el.style.height = '300px';
	const refresh = () => splitView.refreshRenderRange();
	viewport.addEventListener('scroll', refresh);
	window.addEventListener('pagehide', () => viewport.removeEventListener('scroll', refresh), { once: true });
}
let presentation = handle ? bindSashFeedbackPresentation(viewport, 'handle') : undefined;
window.addEventListener('pagehide', () => presentation?.dispose(), { once: true });
window.addEventListener('pagehide', () => splitView.dispose(), { once: true });
for (let index = 0; index < 3; index++) {
	splitView.addView({
		element: document.createElement('div'), onDidChange: AshEvent.None, minimumSize: 0, maximumSize: Number.POSITIVE_INFINITY,
		layout() { },
	}, 100);
}
splitView.layout(horizontal ? 600 : 300, horizontal ? 300 : 600);
window.ashSplitViewFixture = {
	setVisible: (index, visible) => splitView.setViewVisible(index, visible),
	resize: (index, size) => splitView.resizeView(index, size),
	setFeedbackPresentation(enabled) {
		presentation?.dispose();
		presentation = enabled ? bindSashFeedbackPresentation(viewport, 'handle') : undefined;
	},
};

declare global {
	interface Window {
		ashSplitViewFixture: { setVisible(index: number, visible: boolean): void; resize(index: number, size: number): void; setFeedbackPresentation(enabled: boolean): void; };
	}
}
