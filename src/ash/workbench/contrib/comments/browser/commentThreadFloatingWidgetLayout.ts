import type { IRectangle } from '../../../../base/common/layout.js';
import { clamp } from '../../../../base/common/numbers.js';

export interface FloatingPlacement extends IRectangle {
	readonly docked: boolean;
}

export function placeThread(viewport: { width: number; height: number; }, anchor: IRectangle,
	size: { width: number; height: number; }, obstacles: readonly IRectangle[], offset?: { left: number; top: number; }): FloatingPlacement {
	const margin = 6;
	const width = Math.min(size.width, Math.max(1, viewport.width - margin * 2));
	const height = Math.min(size.height, Math.max(1, viewport.height - margin * 2));
	const docked = !offset && viewport.width < width + 220;
	const maxTop = Math.max(margin, viewport.height - margin - height);
	const maxLeft = Math.max(margin, viewport.width - margin - width);
	const left = clamp(offset?.left ?? maxLeft, margin, maxLeft);
	const preferred = clamp(offset?.top ?? (docked ? anchor.top + anchor.height + margin : anchor.top + (anchor.height - height) / 2), margin, maxTop);
	const positions = [preferred, ...obstacles.flatMap(item => [item.top - height - margin, item.top + item.height + margin])];
	const free = positions.filter(top => top >= margin && top <= maxTop && obstacles.every(item =>
		top + height + margin <= item.top || top >= item.top + item.height + margin || left + width <= item.left || left >= item.left + item.width));
	const top = offset ? preferred : free.sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred))[0] ?? preferred;
	return { top, left, width, height, docked };
}

export function connector(anchor: IRectangle, box: IRectangle): string {
	const x = clamp(anchor.left, box.left, box.left + box.width);
	const y = clamp(anchor.top + anchor.height / 2, box.top, box.top + box.height);
	const start = anchor.top + anchor.height / 2;
	if (x === anchor.left && y === start) return '';
	const mid = (anchor.left + x) / 2;
	return `M ${anchor.left} ${start} H ${mid} V ${y} H ${x}`;
}
