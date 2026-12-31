import { generateUuid } from '../../../../base/common/uuid.js';
import type { CanvasShape, CanvasShapeGeometry } from '../../../contrib/canvasEditor/common/model/canvasDocument.js';
import { presetMotion } from '../../../contrib/slides/common/slideAnimation.js';
import { exampleText } from './artifactExampleText.js';

export function geometry(x: number, y: number, width: number, height: number, fill: string): CanvasShapeGeometry {
	return { id: generateUuid(), x, y, width, height, fill, rotation: 0 };
}

export function text(x: number, y: number, width: number, value: string, fontSize: number, fill: string, fontWeight = 400): CanvasShape {
	return { ...geometry(x, y, width, value.split('\n').length * fontSize * 1.3, fill), kind: 'text', text: value, fontSize, fontWeight };
}

export function frame(x: number, width: number, height: number, fill: string, name: string, children: readonly CanvasShape[]): Extract<CanvasShape, { kind: 'frame' }> {
	return { ...geometry(x, 0, width, height, fill), kind: 'frame', name, clip: true, children };
}

export function createSlides(): readonly CanvasShape[] {
	const launch = exampleText('exampleLaunch', 'Studio launch');
	const schedule = exampleText('exampleSchedule', 'Launch schedule');
	const title = text(84, 86, 1100, schedule, 70, '#191e33', 700);
	return [
		frame(0, 1280, 720, '#191e33', launch, [
			text(84, 94, 1050, exampleText('examplePilot', 'Pilot'), 32, '#b8ec79', 600),
			text(84, 242, 1110, launch, 112, '#ffffff', 700),
			text(84, 435, 990, exampleText('exampleSlidesTagline', 'A shared home for the studio’s work'), 42, '#cad0e6'),
			{ ...geometry(84, 602, 300, 10, '#b8ec79'), kind: 'rectangle' },
		]),
		frame(1320, 1280, 720, '#eff1f8', schedule, [
			{ ...title, motion: {
				...presetMotion(title, 'rise', false, { step: 1, index: 0, after: false, delay: 125 }),
				out: { effect: 'fade', exit: true, step: 2, index: 0, after: false, duration: 890, delay: 275, easing: 'ease-in' },
			} },
			...[
				exampleText('examplePilot', 'Pilot'),
				exampleText('exampleFeedback', 'Review feedback'),
				exampleText('exampleRelease', 'Publish launch notes'),
			].map((step, index) => text(90, 244 + index * 112, 1010, `${index + 1}. ${step}`, 50, '#424f75', 600)),
		]),
	];
}
