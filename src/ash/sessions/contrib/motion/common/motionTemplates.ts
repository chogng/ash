import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { CanvasSceneAnchor, CanvasSceneChart, CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import type { MotionFrame, MotionRatio } from './motion.js';
import { animate, compose, group, oval, rect, text } from './motionArtwork.js';
import { cityColors, cityOpening, cityScenes } from './motionExplainer.js';
import { reframeMotion } from './motionLayout.js';

export type MotionSound = 'voiceover' | 'music';

export function motionTemplates() {
	return [
		{
			id: 'explainer', label: localize('sessions.motion.explainer', 'Explainer'), short: localize('sessions.motion.explainer', 'Explainer'),
			prompt: localize('sessions.motion.explainerPrompt', 'An explainer about'), seconds: 45, sound: 'voiceover',
			colors: cityColors,
		},
		{
			id: 'demo', label: localize('sessions.motion.demo', 'Product demo'), short: localize('sessions.motion.demoShort', 'Demo'),
			prompt: localize('sessions.motion.demoPrompt', 'A product demo of'), seconds: 30, sound: 'voiceover',
			colors: ['#f5efe0', '#49172d', '#727132', '#ff9988'],
			title: localize('sessions.motion.market', 'Market day.'), detail: localize('sessions.motion.fresh', 'Fresh picks every week.'),
		},
		{
			id: 'launch', label: localize('sessions.motion.launch', 'Launch video'), short: localize('sessions.motion.launchShort', 'Launch'),
			prompt: localize('sessions.motion.launchPrompt', 'A launch video for'), seconds: 20, sound: 'music',
			colors: ['#f1ebdf', '#172d47', '#ec7725', '#fcb60a'],
			title: localize('sessions.motion.build', 'Build together.'), detail: localize('sessions.motion.opening', 'A new space for the city.'),
		},
		{
			id: 'hype', label: localize('sessions.motion.hype', 'Hype video'), short: localize('sessions.motion.hypeShort', 'Hype'),
			prompt: localize('sessions.motion.hypePrompt', 'A hype video for'), seconds: 20, sound: 'music',
			colors: ['#f7d4a6', '#211d32', '#bd6625', '#ffa637'],
			title: localize('sessions.motion.bread', 'Fresh out.'), detail: localize('sessions.motion.oven', 'From the oven to the street.'),
		},
		{
			id: 'logo', label: localize('sessions.motion.logo', 'Logo reveal'), short: localize('sessions.motion.logoShort', 'Logo'),
			prompt: localize('sessions.motion.logoPrompt', 'A logo reveal for'), seconds: 5, sound: 'music',
			colors: ['#f6efe5', '#30134c', '#fa5842', '#f6b8d2'],
			title: localize('sessions.motion.loopTitle', 'Orbit'), detail: localize('sessions.motion.orbit', 'Around and around.'),
		},
	] as const;
}

export type MotionTemplate = ReturnType<typeof motionTemplates>[number];
export interface MotionBrief {
	readonly template: MotionTemplate;
	readonly seconds: number;
	readonly ratio: MotionRatio;
	readonly sound?: MotionSound;
}

/** Template thumbnails are actual editable layers, also used for the first shot of a local film. */
function motionCover(template: MotionTemplate): CanvasShape[] {
	const [paper, ink, primary, accent] = template.colors;
	const shapes: CanvasShape[] = [];
	switch (template.id) {
		case 'launch': {
			for (const [x, y] of [[45, 80], [782, 43], [1160, 83]]) {
				shapes.push(animate(group([oval(x, y, 96, 60, '#f6e5bd'), oval(x + 42, y - 26, 75, 76, '#f6e5bd'), oval(x + 84, y, 80, 50, '#f6e5bd')]), 42, 0, 3600, true));
			}
			for (let i = 0; i < 6; i++) {
				const x = i * 232 - 112;
				const color = [accent, primary, ink][i % 3];
				const building: CanvasShape[] = [rect(x + 14, 525, 211, 195, '#d6c7ae'), rect(x, 510, 208, 192, color)];
				for (let j = 0; j < 12; j++) {
					const wx = x + 12 + j % 4 * 48, wy = 523 + Math.floor(j / 4) * 45;
					building.push(rect(wx, wy, 39, 37, '#142a42'));
				}
				building.push(rect(x + 84, 661, 42, 41, ink));
				shapes.push(animate(group(building), 0, 18 + (i % 3) * 46, 2300 + i * 170, true));
			}
			shapes.push(animate(group([
				oval(508, 295, 264, 34, '#d2c7b5'), oval(523, 177, 234, 234, accent),
				rect(520, 295, 250, 120, paper), rect(520, 285, 240, 24, '#de8505'),
				rect(509, 297, 262, 18, '#fffef8'), rect(630, 175, 25, 107, '#ffdd6b'),
				rect(545, 217, 12, 59, '#fffde9', 22),
			]), 0, -55, 1850, true));
			break;
		}
		case 'demo': {
			shapes.push(rect(0, 0, 1280, 720, primary), rect(82, 0, 1120, 720, paper), rect(82, 0, 1120, 70, ink),
				text(template.title, 130, 95, 890, 72, ink));
			for (let i = 0; i < 3; i++) {
				const x = 134 + i * 345;
				shapes.push(rect(x, 211, 310, 405, '#ffffff'), rect(x, 211, 310, 209, [primary, '#c49953', accent][i]),
					rect(x + 20, 460, 210, 17, ink), rect(x + 20, 506, 140, 13, '#aaaa99'), rect(x + 210, 551, 78, 41, accent));
			}
			shapes.push(rect(270, 238, 40, 58, ink), rect(254, 283, 72, 137, ink), rect(254, 332, 72, 49, paper),
				oval(556, 237, 160, 160, ink), oval(568, 249, 136, 136, paper), rect(640, 295, 89, 15, ink, -20),
				oval(906, 257, 120, 140, primary), animate(group([rect(713, 556, 30, 81, ink, -34), rect(679, 565, 64, 26, ink, 19)]), 215, -141, 2350, true));
			break;
		}
		case 'hype': {
			shapes.push(rect(0, 0, 1280, 720, ink));
			for (let row = 0; row < 3; row++) {
				const y = row * 238 - 30;
				const rolls: CanvasShape[] = [];
				for (let col = -1; col < 8; col++) {
					const x = col * 190;
					rolls.push(oval(x, y, 176, 144, primary), rect(x + 58, y + 17, 12, 43, accent, 35), rect(x + 102, y + 13, 12, 43, accent, 35));
				}
				shapes.push(animate(group(rolls), row % 2 ? 160 : -160, 0, 3200, true),
					rect(0, y + 109, 1280, 70, '#3a3141'), rect(0, y + 117, 1280, 12, '#77616a'));
			}
			break;
		}
		case 'logo': {
			shapes.push(rect(0, 0, 1280, 720, ink));
			for (let i = 0; i < 8; i++) {
				const angle = i * Math.PI / 4;
				const mark = oval(594 + Math.cos(angle) * 164, 314 + Math.sin(angle) * 164, 92, 92, i % 2 ? primary : accent);
				shapes.push(animate(mark, -Math.cos(angle) * 80, -Math.sin(angle) * 80, 1000 + i * 90, true));
			}
			shapes.push(oval(586, 306, 108, 108, paper));
			break;
		}
		case 'explainer': return cityOpening().children;
	}
	return shapes;
}

export function createMotionCover(template: MotionTemplate): MotionFrame {
	return {
		kind: 'frame', id: generateUuid(), x: 0, y: 0, width: 1280, height: 720, rotation: 0, clip: true,
		fill: template.colors[0], scene: { duration: 3500 }, children: motionCover(template),
	};
}

function shortFilm(template: Exclude<MotionTemplate, { id: 'explainer'; }>) {
	const [paper, ink, primary, accent] = template.colors;
	const scale = { launch: 1.52, hype: 1.8, demo: 0.6, logo: 1.32 }[template.id];
	const shots = [
		{
			name: localize('sessions.motion.open', 'Opening'), fill: template.id === 'launch' ? paper : template.id === 'demo' ? primary : ink,
			...compose([motionCover(template), 640, 360, 0.5, scale])
		},
	];
	if (template.id !== 'logo') {
		const caption = animate(text(template.detail, 74, 161, 720, 94, paper), -50, 0, 660);
		const bars = Array.from({ length: 5 }, (_, i) => animate(rect(843 + 94 * i, 230 - 98 * i, 74, 680, i % 2 ? primary : accent, 22), 0, 125, 1420 + i * 350, true));
		shots.push({
			name: localize('sessions.motion.detail', 'Detail'), fill: ink,
			...compose([[caption], 434, 269, 0.19, 0.85], [bars, 1070, 315, 0.78, 1])
		});
	}
	const mark = [animate(oval(900, 150, 420, 420, primary), -130, 0, 2600, true), animate(oval(992, 240, 240, 240, accent), -130, 0, 2600, true)];
	const title = animate(text(template.title, 78, 240, 750, 110, ink), 0, 52, 550);
	shots.push({
		name: localize('sessions.motion.close', 'Close'), fill: paper,
		...compose([mark, 1045, 360, 0.68, 1.07], [[title], 453, 323, 0.24, 0.84])
	});
	return shots.map(shot => ({ ...shot, weight: 1 }));
}

export function createMotionTemplate(brief: MotionBrief): readonly MotionFrame[] {
	const { template, ratio } = brief;
	const shots: readonly { name: string; fill: string; weight: number; children: CanvasShape[]; portrait: readonly CanvasSceneAnchor[]; chart?: CanvasSceneChart; }[] =
		template.id === 'explainer' ? cityScenes() : shortFilm(template);
	const weight = shots.reduce((total, shot) => total + shot.weight, 0);
	let progress = 0, time = 0;
	return shots.map((shot, index) => {
		progress += shot.weight;
		const end = Math.round(progress / weight * brief.seconds * 1000);
		const duration = end - time;
		time = end;
		return reframeMotion({
			kind: 'frame', id: generateUuid(), name: shot.name, x: index * 1320, y: 0, width: 1280, height: 720, rotation: 0, clip: true,
			scene: { duration, portrait: shot.portrait, ...(shot.chart && { chart: shot.chart }) }, fill: shot.fill, children: shot.children,
		}, ratio);
	});
}
