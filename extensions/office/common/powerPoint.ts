type Easing = 'ease' | 'ease-in' | 'ease-out' | 'ease-in-out';
export type PptxCurves = readonly (readonly [Easing, readonly { offset: number; progress: number; }[]])[];

type Link = { url: string; } | { slideIndex: number; };
type Fill = { type: 'solid'; color: string; opacity: number; } | { type: 'none'; };
interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
	rotation?: number;
	link?: Link;
}

interface TextStyle {
	fontFamily?: string;
	fontSize?: number;
	color?: string;
	bold?: boolean;
	italic?: boolean;
	underline?: boolean;
	strikethrough?: boolean;
	alignment?: 'left' | 'center' | 'right' | 'justify';
	lineSpacing?: number;
	spaceBefore?: number;
	letterSpacing?: number;
	link?: Link;
}

export type PptxLayer =
	| { kind: 'text'; text: string | { text: string; style: TextStyle; }[]; box: Box & TextStyle & { opacity?: number; verticalAlignment?: 'top' | 'middle' | 'bottom'; wrap?: boolean; }; }
	| { kind: 'image'; source: string; box: Box & { altText?: string; opacity?: number; crop?: PptxCrop; }; }
	| { kind: 'shape'; shape: 'rect' | 'ellipse'; box: Box & { fill?: Fill; }; }
	| { kind: 'path'; path: string; box: Box & { fill: Fill; stroke: { color: string; opacity: number; width: number; join?: 'miter' | 'round' | 'bevel'; dash?: number[]; }; }; };

interface PptxCrop { readonly x: number; readonly y: number; readonly width: number; readonly height: number; }
interface MotionPoint { readonly x: number; readonly y: number; readonly offset: number; }

/** Positions and travel use pixels. Time offsets are fractions of the duration. */
export interface PptxAnimation {
	readonly layer: number;
	readonly trigger?: 'onClick' | 'withPrevious' | 'afterPrevious';
	readonly entrance?: 'fadeIn' | 'zoomIn' | 'bounceIn' | 'flyIn';
	readonly exit?: 'fadeOut' | 'zoomOut' | 'bounceOut' | 'flyOut';
	readonly direction?: 'inSlightly' | 'outSlightly' | 'fromBottom' | 'fromTop' | 'fromLeft' | 'fromRight';
	readonly emphasis?: 'spin';
	readonly motion?: readonly MotionPoint[];
	readonly durationMs?: number;
	readonly delayMs?: number;
	readonly repeatMode?: 'untilEndOfSlide';
	readonly transform?: { points: { offset: number; values: number[]; }[]; cover?: boolean; };
	readonly travel?: number;
	readonly groupDelay?: number;
	readonly additiveMotion?: boolean;
	readonly easing?: Easing | 'linear';
}

export interface PptxPage {
	readonly name?: string;
	readonly notes?: string;
	readonly background: string;
	readonly layers: PptxLayer[];
	readonly animations: PptxAnimation[];
}

/** Decoded pages use pixels, including group-local coordinates. Media stays in the package. */
export interface PptxPresentation {
	readonly width: number;
	readonly height: number;
	readonly slides: readonly PptxSlide[];
}

export interface PowerPointPages extends PptxPresentation {
	readonly pageCount: number;
	readMedia(id: string): Promise<Uint8Array> | undefined;
}

export interface PptxSlide {
	readonly id: string;
	readonly backgroundColor?: string;
	readonly backgroundGradient?: PptxGradient;
	readonly backgroundImage?: PptxPicture;
	readonly notes?: string;
	readonly elements: readonly PptxElement[];
	readonly animations: readonly PptxCue[];
	readonly partial: boolean;
}

export type PptxCue = {
	readonly targetId: string;
	readonly start: 'onClick' | 'withPrevious' | 'afterPrevious';
	readonly duration: number;
	readonly delay: number;
} & ({
	readonly effect: 'flyFromTop' | 'flyFromRight' | 'flyFromBottom' | 'flyFromLeft' | 'zoom' | 'bounce' | 'fade' | 'appear' | 'float' | 'wipeUp' | 'wipeDown' | 'unknown';
	readonly exit: boolean;
	readonly easing?: Easing;
	readonly offsets?: never;
} | {
	readonly effect: 'move';
	readonly exit: false;
	/** Sampled paths include easing in the timestamps. */
	readonly easing: Easing | 'linear' | 'sampled';
	readonly offsets: readonly MotionPoint[];
});

export type PptxElement = {
	readonly id: string;
	readonly bounds: { x: number; y: number; width: number; height: number; rotation: number; };
} & (
		| { readonly kind: 'group'; readonly children: readonly PptxElement[]; }
		| { readonly kind: 'picture'; readonly picture: PptxPicture; }
		| { readonly kind: 'drawing'; readonly drawing: PptxDrawing; }
	);

export interface PptxPicture {
	readonly name: string;
	readonly imageId?: string;
	readonly equation: boolean;
	readonly video?: { readonly id: string; readonly mediaType: 'video/mp4' | 'video/webm'; };
	readonly opacity: number;
	readonly crop: PptxCrop;
	/** Visible image rectangle relative to the frame after removing outside padding. */
	readonly placement: PptxCrop;
}

interface Color { readonly color: string; readonly opacity?: number; }
interface Shadow extends Color { readonly x: number; readonly y: number; readonly blur: number; }

export interface PptxGradient {
	readonly angle: number;
	readonly scaled: boolean;
	readonly stops: readonly (Color & { position: number; })[];
}

type Arrow = 'triangle' | 'line' | 'circle' | 'diamond';

export interface PptxDrawing {
	/** Preserve the preset name even when a consumer cannot draw it. */
	readonly geometry: string;
	/** Fractional position of the triangle apex or inner radius of a five-point star. */
	readonly adjustment?: number;
	readonly radius?: number;
	readonly flipHorizontal?: boolean;
	readonly flipVertical?: boolean;
	readonly startArrow?: Arrow;
	readonly endArrow?: Arrow;
	readonly fill?: Color;
	readonly gradient?: PptxGradient;
	readonly stroke?: { color?: string; opacity?: number; width?: number; };
	readonly shadow?: Shadow;
	readonly innerShadow?: Shadow;
	readonly placeholder?: boolean;
	readonly text?: {
		readonly runs: readonly PptxTextRun[];
		readonly verticalAlignment?: 'top' | 'middle' | 'bottom';
		readonly wrap?: boolean;
		readonly left?: number;
		readonly right?: number;
		readonly top?: number;
		readonly bottom?: number;
	};
}

export interface PptxTextRun {
	readonly text: string;
	readonly fontFamily?: string;
	readonly eastAsiaFont?: string;
	readonly fontSize?: number;
	readonly color?: string;
	readonly bold?: boolean;
	readonly italic?: boolean;
	readonly underline?: boolean;
	readonly strikethrough?: boolean;
	readonly alignment?: 'left' | 'center' | 'right' | 'justify';
	readonly lineHeight?: number;
	readonly lineSpacing?: number;
	readonly letterSpacing?: number;
	readonly spaceBefore?: number;
	readonly spaceAfter?: number;
	readonly paragraphIndent?: number;
}
