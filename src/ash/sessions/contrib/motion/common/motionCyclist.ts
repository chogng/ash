import { translateCanvasMotion, type CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { canvasShapeContours } from '../../canvasEditor/common/model/canvasVector.js';
import { group, oval, path, rect, track, type Point } from './motionArtwork.js';

const tire = '#102c2b';
const shadow = '#11282b';
const skin = '#b65231';
const highlight = '#d67045';
const paper = '#f8f3e3';
const orange = '#f16538';
const green = '#47866f';
const cycle = 2160;
const tau = 2 * Math.PI;
const hip: Point = [128, -176];
const crank: Point = [168, -19];

function assembly(parts: CanvasShape[], left: number, top: number, width: number, height: number): CanvasShape {
	const children = parts.map(shape => {
		const moved = { ...shape, x: shape.x - left, y: shape.y - top };
		return shape.motion ? { ...moved, motion: translateCanvasMotion(shape.motion, shape, moved) } : moved;
	});
	return { ...group(children), x: left, y: top, width, height, contentWidth: width, contentHeight: height };
}

function ring(cx: number, cy: number, radius: number, stroke: string, strokeWidth: number): CanvasShape {
	const circle = oval(cx - radius, cy - radius, radius * 2, radius * 2, '#00000000');
	return { ...circle, kind: 'path', nodes: canvasShapeContours(circle)[0].nodes, closed: true, stroke, strokeWidth };
}

function wheel(x: number): CanvasShape {
	const parts = Array.from({ length: 9 }, (_, index) => rect(-108, -0.8, 216, 1.6, tire, index * 20));
	parts.push(ring(0, 0, 108, paper, 7), ring(0, 0, 114, tire, 11), ring(0, 0, 104, tire, 2),
		oval(-8, -8, 16, 16, tire), rect(-3, -104, 6, 9, orange));
	const shape = assembly(parts, -120, -120, 240, 240);
	// The chain turns the rear wheel twice for each turn of the crank.
	return track({ ...shape, x: x - 120 }, cycle / 2, 1, p => ({ rotation: p * 360 }));
}

/** Solve both legs at each pose, then store the rigid segments as ordinary Motion keyframes. */
function pedalPose(progress: number, near: boolean) {
	const theta = progress * tau + (near ? 0 : Math.PI);
	const foot: Point = [crank[0] + 49 * Math.cos(theta), crank[1] + 49 * Math.sin(theta)];
	const ankle: Point = [foot[0] - 14, foot[1] - 17];
	const dx = ankle[0] - hip[0], dy = ankle[1] - hip[1];
	const length = Math.hypot(dx, dy);
	const bend = Math.sqrt(115 ** 2 - (length / 2) ** 2) / length;
	const knee: Point = [hip[0] + dx / 2 + dy * bend, hip[1] + dy / 2 - dx * bend];
	return { hip, knee, ankle, foot };
}

function leg(near: boolean): CanvasShape[] {
	type Joint = keyof ReturnType<typeof pedalPose>;
	const limb = (start: Joint, end: Joint, fill: string, width: number, fraction = 1) => {
		const length = 115 * fraction;
		const segment = path(fill, [0, 0], [[length, 0]], width);
		const pose = (p: number) => {
			const positions = pedalPose(p, near);
			const a = positions[start], b = positions[end];
			const dx = b[0] - a[0], dy = b[1] - a[1];
			return {
				x: a[0] + dx * fraction / 2 - length / 2, y: a[1] + dy * fraction / 2,
				rotation: Math.atan2(dy, dx) * 180 / Math.PI,
			};
		};
		return track({ ...segment, ...pose(0) }, cycle, 24, pose);
	};
	const pants = near ? tire : '#0a2422';
	const shoe = assembly([
		path(near ? orange : '#993720', [-33, -17], [[-30, -24, -24, -20], [-13, -16], [-2, -21], [13, -10], [30, -6], [31, 0], [-32, 0]]),
		path(paper, [-31, -1], [[30, -1]], 5), path(shadow, [-14, 5], [[19, 5]], 6),
	], -33, -24, 66, 32);
	const position = (p: number) => {
		const { foot } = pedalPose(p, near);
		return { x: foot[0] - 33, y: foot[1] - 24, rotation: Math.cos(p * tau) * (near ? 7 : -7) };
	};
	return [
		limb('hip', 'knee', near ? highlight : '#8e3b2a', 31),
		limb('knee', 'ankle', near ? highlight : '#8e3b2a', 31),
		limb('hip', 'knee', pants, 52, 0.65),
		oval(hip[0] - 31, hip[1] - 31, 62, 62, pants),
		limb('ankle', 'knee', paper, 30, 0.28),
		track({ ...shoe, ...position(0) }, cycle, 24, position),
	];
}

function rider(): CanvasShape {
	const head = assembly([
		path(highlight, [-27, -13], [[-18, -43, 14, -33], [35, -24, 30, -3], [38, 7], [29, 10], [26, 28], [9, 39, -7, 22], [-26, 13]]),
		path(shadow, [-34, -9], [[-25, -40, 6, -26], [9, -9], [2, -2], [-1, 11], [-14, 7], [-21, 19], [-43, 12, -34, -9]]),
		oval(-10, -4, 12, 12, highlight), path(shadow, [3, -9], [[32, -4]], 4),
		path(shadow, [15, -7], [[31, -7], [27, 2], [19, 2]]), path(shadow, [23, 16], [[28, 15]], 2),
		path(orange, [-40, -10], [[-33, -67, 33, -28], [42, -15], [28, -11], [-12, -11], [-28, -1]]),
		path(shadow, [-20, -28], [[-7, -33]], 5), path(shadow, [5, -34], [[16, -31]], 5),
		path(shadow, [-13, -5], [[1, 24], [13, 29]], 3),
	], -45, -50, 90, 100);
	const body = assembly([
		path(skin, [193, -256], [[254, -205], [324, -195]], 20),
		path(shadow, [134, -220], [[97, -207, 95, -174], [145, -147], [188, -186], [170, -224]]),
		path(skin, [195, -254], [[215, -299]], 28),
		{ ...head, x: 177, y: -362, rotation: 18 },
		path(green, [99, -203], [[107, -236, 149, -266], [168, -279, 196, -280], [218, -267], [241, -251, 212, -219], [175, -182], [136, -195]]),
		path(paper, [110, -231], [[153, -273, 190, -280], [197, -270], [149, -250, 136, -222]]),
		path(tire, [91, -204], [[116, -248], [134, -280, 151, -277], [170, -269, 170, -237], [136, -195]]),
		path(orange, [81, -220], [[103, -267], [113, -286, 130, -279], [151, -265], [136, -259, 132, -241], [116, -207]]),
		path(paper, [88, -236], [[120, -222]], 5),
		path(tire, [187, -204], [[193, -225, 210, -249], [235, -244], [225, -209], [194, -194]]),
		path(highlight, [211, -240], [[230, -187], [313, -194]], 22),
		oval(305, -203, 26, 20, tire), path(green, [200, -254], [[219, -224]], 44),
		path(paper, [201, -218], [[231, -231]], 7),
	], 76, -370, 260, 230);
	return track(body, cycle / 2, 8, p => ({ y: body.y + 2.6 * Math.sin(p * tau) }));
}

export function cyclist(): CanvasShape {
	const arm = path(shadow, [0, 0], [[49, 0]], 9);
	const bike = assembly([
		oval(-132, 105, 606, 18, '#0c1c2455'), wheel(0), wheel(346), ...leg(false),
		path(shadow, [0, -3], [[168, -44], [182, 2], [0, 4]], 3),
		path(orange, [0, 0], [[126, -146], [287, -146], [168, -19], [0, 0], [126, -146], [168, -19]], 12),
		path(shadow, [124, -146], [[115, -175]], 8),
		path(shadow, [76, -188], [[157, -185], [172, -179, 159, -174], [115, -173], [81, -166, 76, -188]]),
		path(shadow, [346, 0], [[309, -83], [283, -164], [306, -198], [328, -198]], 10),
		path(orange, [291, -136], [[309, -83], [346, 0]], 11),
		path(shadow, [329, -198], [[390, -187, 335, -159]], 10),
		path(shadow, [313, -196], [[361, -190, 320, -104]], 3),
		ring(168, -19, 24, shadow, 8), oval(160, -27, 16, 16, shadow),
		track({ ...arm, x: 168, y: -19 }, cycle, 24, p => ({
			x: 168 + 24.5 * (Math.cos(p * tau) - 1), y: -19 + 24.5 * Math.sin(p * tau), rotation: p * 360,
		})),
		rider(), ...leg(true),
	], -135, -370, 610, 500);
	const scale = 0.946;
	const shape = { ...bike, width: bike.width * scale, height: bike.height * scale, x: 688 - 135 * scale, y: 520 - 370 * scale };
	return track(shape, 3500, 8, p => ({ x: shape.x + 105 * (1 - (1 - p) ** 2) }), false);
}
