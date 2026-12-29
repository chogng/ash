import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { CanvasSceneChart, CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { animate, compose, group, oval, path, rect, text, track, type Point } from './motionArtwork.js';
import { cyclist } from './motionCyclist.js';

export const cityPalette = ['#f8f3e3', '#11392f', '#f16538', '#ffbe49', '#a8c8ac', '#47866f'] as const;
const [paper, ink, orange, yellow, mint, green] = cityPalette;
export const cityColors = [paper, ink, green, yellow] as const;

function masthead(dark = false): CanvasShape[] {
	const color = dark ? paper : ink;
	return [
		...[78, 92, 106].map(x => rect(x, 57, 9, 25, dark ? yellow : orange, 28)),
		text(localize('sessions.motion.cityLab', 'City Lab'), 130, 49, 235, 30, color),
		{ ...text(localize('sessions.motion.report', 'Q3   /   COMMUTE REPORT'), 650, 56, 560, 19, color), textAlign: 'right', letterSpacing: 2 },
	];
}

function skyline(): CanvasShape[] {
	const blocks: CanvasShape[] = [path(mint, [0, 562], [[215, 613, 444, 488], [547, 428, 758, 491], [969, 554, 1348, 381], [1348, 657], [0, 657]])];
	for (const [i, height] of [95, 64, 124, 206, 96, 158, 62, 90, 185, 136, 224, 95].entries()) {
		const x = 488 + i * 78, width = 38 + i % 3 * 15;
		blocks.push(rect(x, 549 - height, width, height + 71, mint));
		if (i % 2 === 0) blocks.push(rect(x + 6, 539 - height, width * 0.4, 12, mint));
		for (let j = 0; j < 12; j++) blocks.push(rect(x + 7 + (j % 3) * (width - 5) / 3, 565 - height + Math.floor(j / 3) * 22, 4, 9, paper));
	}
	const trees = [path(green, [-20, 550], [[215, 511, 410, 573], [565, 606, 845, 491], [1125, 376, 1430, 460], [1430, 720], [-20, 720]])];
	for (const [x, y, scale] of [[556, 513, 0.54], [614, 501, 0.85], [646, 547, 0.55], [1095, 510, 0.74], [1270, 505, 1.14], [1341, 483, 1.55]]) {
		trees.push(oval(x - 30 * scale, y - 77 * scale, 60 * scale, 124 * scale, green),
			path(ink, [x, y - 42 * scale], [[x, y + 90 * scale]], 3.8 * scale),
			path(ink, [x - 16 * scale, y - 2 * scale], [[x, y + 11 * scale], [x + 13 * scale, y - 20 * scale]], 3.8 * scale));
	}
	return [
		oval(692, 105, 492, 492, yellow),
		animate(path(paper, [480, 335], [[490, 318, 540, 318], [568, 276, 603, 305], [662, 241, 705, 313], [754, 313, 765, 335]]), -36, 0, 7800, true),
		animate(path(paper, [1013, 193], [[1037, 174, 1068, 179], [1083, 141, 1122, 152], [1170, 105, 1207, 171], [1248, 165, 1271, 193]]), -44, 0, 6400, true),
		track(group(blocks), 3500, 1, p => ({ x: -76 * p }), false),
		track(group(trees), 3500, 1, p => ({ x: -92 * p }), false),
		path(mint, [0, 575], [[163, 528, 395, 576], [627, 624, 856, 590], [1085, 556, 1290, 540], [1290, 654], [0, 654]]),
		path(ink, [0, 579], [[220, 555, 420, 602], [620, 649, 933, 608], [1150, 570, 1282, 594], [1282, 720], [0, 720]]),
		...[[608, 176], [799, 137], [1002, 177], [1205, 259]].map(([x, y], i) => animate(
			path(ink, [x - 20, y - 4], [[x - 7, y - 6, x, y + 4], [x + 6, y - 6, x + 18, y - 9]], 3), 10, 8, 2300 + i * 380, true)),
		track(group(Array.from({ length: 12 }, (_, i) => ({ ...rect(i * 130, 676, 68, 4, paper), opacity: 0.55 }))), 850, 1, p => ({ x: -130 * p })),
	];
}

export function cityOpening() {
	const title: CanvasShape[] = [
		text(localize('sessions.motion.commute', 'The city'), 66, 134, 620, 143, ink),
		text(localize('sessions.motion.rides', 'rides.'), 66, 265, 599, 154, green),
		{ ...text(localize('sessions.motion.weekday', 'Weekday trips by bike'), 74, 462, 535, 34, ink), fontWeight: 500 },
	];
	return compose([[...skyline(), cyclist()], 900, 720, 1, 1, true], [title, 368, 315, 0.267, 1.02], [masthead(), 640, 70, 0.06, 0.56]);
}

function chart(link: string) {
	const columns: { bar: string; label: string; }[] = [];
	const title: CanvasShape[] = [
		animate(text('18%', 65, 150, 557, 210, yellow), -36, 0, 600),
		{ ...text(localize('sessions.motion.bikeShare', 'of trips were by bike in Q3.'), 78, 395, 555, 38, paper), fontWeight: 500 },
	];
	const parts: CanvasShape[] = [];
	for (let i = 0; i < 5; i++) parts.push({ ...rect(680, 575 - 104 * i, 532, 1.25, paper), opacity: 0.24 });
	for (const [i, value] of [10, 14, 18].entries()) {
		const x = 704 + 181 * i, height = value / 24 * 409, y = 575 - height;
		const bar = animate(rect(x, y, 119, height, [green, mint, yellow][i]), 0, 55, 660 + i * 200);
		const label = text(value + '%', x, y - 50, 119, 28, paper);
		columns.push({ bar: bar.id, label: label.id });
		parts.push(bar, { ...label, textAlign: 'center' },
			{ ...text('Q' + (i + 1), x, 593, 119, 26, paper), textAlign: 'center' });
	}
	const chart: CanvasSceneChart = { kind: 'columns', link, headline: title[0].id, columns, primary: 2, height: 409, maximum: 24 };
	return { chart, ...compose([title, 354, 306, 0.26, 1.05], [parts, 946, 370, 0.7, 1.08], [masthead(true), 640, 70, 0.06, 0.56]) };
}

function trips(link: string) {
	const markers: string[] = [];
	const title: CanvasShape[] = [
		text(localize('sessions.motion.ratioFirst', '18 in'), 68, 165, 510, 129, ink), text('100', 68, 285, 540, 139, orange),
		{ ...text(localize('sessions.motion.wheels', 'weekday trips on two wheels.'), 74, 456, 560, 36, ink), fontWeight: 500 },
	];
	const parts: CanvasShape[] = [];
	for (let row = 0; row < 10; row++) {
		const dots = Array.from({ length: 10 }, (_, i) => {
			const x = 676 + i * 53, y = 121 + row * 53;
			const marker = oval(x, y, 38, 38, orange);
			markers.push(marker.id);
			return [oval(x, y, 38, 38, mint), { ...marker, opacity: row * 10 + i < 18 ? 1 : 0 }];
		}).flat();
		parts.push(animate(group(dots), 0, 20, 300 + 85 * row));
	}
	const chart: CanvasSceneChart = { kind: 'dots', link, headline: title[0].id, markers };
	return { chart, ...compose([title, 364, 337, 0.264, 1.03], [parts, 933, 379, 0.70, 1.06], [masthead(), 640, 70, 0.06, 0.56]) };
}

function route() {
	const stops: Point[] = [[605, 566], [740, 611], [859, 423], [1038, 482], [1168, 275], [1045, 235]];
	const parts: CanvasShape[] = [
		path(mint, [511, 732], [[523, 541, 682, 499], [813, 439, 891, 246], [976, 44, 1241, -29], [1320, -29], [1320, 740]]),
		path(paper, [1360, 243], [[848, 91, 914, 529], [943, 670, 729, 774]], 107),
	];
	for (let i = 0; i < 6; i++) {
		parts.push({ ...path(paper, [606 + i * 123, 691], [[1024 + i * 123, 36]], 11), opacity: 0.6 },
			{ ...path(paper, [567, 580 - i * 129], [[1286, 826 - i * 129]], 11), opacity: 0.6 });
	}
	const marker = group([oval(0, 0, 58, 58, ink), oval(14, 14, 30, 30, yellow)]);
	parts.push(path(paper, stops[0], stops.slice(1), 23), path(orange, stops[0], stops.slice(1), 14),
		oval(585, 546, 40, 40, ink), oval(596, 557, 18, 18, paper),
		track({ ...marker, x: 576, y: 537, width: 58, height: 58, contentWidth: 58, contentHeight: 58 }, 2100, 5, p => {
			const [x, y] = stops[Math.round(p * 5)];
			return { x: x - 29, y: y - 29 };
		}, false),
		text(localize('sessions.motion.downtown', 'DOWNTOWN'), 985, 153, 200, 19, ink), text(localize('sessions.motion.park', 'PARK'), 575, 603, 120, 19, ink));
	const title: CanvasShape[] = [
		text(localize('sessions.motion.join', 'Connect'), 65, 177, 590, 113, ink),
		text(localize('sessions.motion.lanes', 'the lanes.'), 65, 287, 606, 114, green),
		{ ...text(localize('sessions.motion.routes', 'From the park to downtown.'), 71, 437, 545, 35, ink), fontWeight: 500 },
	];
	return compose([parts, 901, 720, 1, 1.01], [title, 358, 322, 0.262, 1.04], [masthead(), 640, 70, 0.06, 0.56]);
}

function closing() {
	const arrow = group([
		oval(772, 179, 388, 388, yellow), path(ink, [856, 373], [[1061, 373]], 29), path(ink, [971, 285], [[1060, 373], [971, 461]], 29),
	]);
	const title: CanvasShape[] = [
		text(localize('sessions.motion.space', 'More room'), 66, 212, 658, 113, paper),
		text(localize('sessions.motion.toRide', 'to ride.'), 66, 326, 620, 125, mint),
		{ ...text(localize('sessions.motion.cityLab', 'City Lab'), 76, 485, 500, 38, paper), fontWeight: 500 },
	];
	return compose([[track(arrow, 2500, 1, p => ({ x: 90 * p }), false)], 1011, 373, 0.705, 1.14],
		[title, 374, 374, 0.28, 0.99], [masthead(true), 640, 70, 0.06, 0.56]);
}

export function cityScenes() {
	const link = generateUuid();
	return [
		{ name: localize('sessions.motion.open', 'Opening'), fill: paper, weight: 7, ...cityOpening() },
		{ name: localize('sessions.motion.q3Share', 'Q3 share'), fill: ink, weight: 7, ...chart(link) },
		{ name: localize('sessions.motion.trips', 'Trips'), fill: paper, weight: 5, ...trips(link) },
		{ name: localize('sessions.motion.route', 'Route'), fill: paper, weight: 6, ...route() },
		{ name: localize('sessions.motion.close', 'Close'), fill: ink, weight: 5, ...closing() },
	];
}
