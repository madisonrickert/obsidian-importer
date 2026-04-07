import { genUid, arrayBufferToBase64 } from '../../util';
import { getTracesWithBrushes } from './inkml';

// --- Types ---

export interface PositionedBlock {
	x: number;
	y: number;
	width: number;
	height: number;
	type: 'text' | 'image';
	textContent?: string;
	fontSize?: number;
	imageSrc?: string;
	imageData?: ArrayBuffer;
	imageMimeType?: string;
	imageWidth?: number;
	imageHeight?: number;
}

export interface InkStroke {
	points: number[][];
	color: string;
	strokeWidth: number;
	opacity: number;
}

interface ExcalidrawElement {
	id: string;
	type: string;
	x: number;
	y: number;
	width: number;
	height: number;
	angle: number;
	strokeColor: string;
	backgroundColor: string;
	fillStyle: string;
	strokeWidth: number;
	strokeStyle: string;
	roughness: number;
	opacity: number;
	groupIds: string[];
	frameId: null;
	index: string;
	roundness: null;
	seed: number;
	version: number;
	versionNonce: number;
	isDeleted: boolean;
	boundElements: null;
	updated: number;
	link: null;
	locked: boolean;
	[key: string]: unknown;
}

// --- Constants ---

const PT_TO_PX = 1.333;
// Excalidraw's Helvetica renders wider than OneNote's Calibri at the same font size,
// causing more line wraps and more vertical space. Scale font size down to compensate
// so that text blocks occupy the same vertical space and ink annotations align correctly.
const FONT_SCALE = 0.85;
// InkML coordinates are in himetric units (0.01mm).
// Convert to pixels at 96 DPI: 1 himetric = 96 / 2540 px
const HIMETRIC_TO_PX = 96 / 2540;

// --- Detection ---

/**
 * Count elements with absolute positioning in a page's HTML.
 */
function countPositionedElements(pageElement: HTMLElement): number {
	const allElements = pageElement.querySelectorAll('*');
	let count = 0;
	for (const el of Array.from(allElements)) {
		const style = (el as HTMLElement).getAttribute?.('style') || '';
		if (style.includes('position:absolute') && style.includes('left:') && style.includes('top:')) {
			count++;
		}
	}
	return count;
}

/**
 * Returns true if the page has absolutely-positioned content blocks.
 */
export function hasPositionedLayout(pageElement: HTMLElement): boolean {
	return countPositionedElements(pageElement) >= 1;
}

/**
 * Determine whether this page has enough spatial complexity to warrant Excalidraw output.
 */
export function needsExcalidraw(blocks: PositionedBlock[], strokes: InkStroke[]): boolean {
	if (blocks.length >= 2) return true;
	if (strokes.length > 0) return true;
	return false;
}

// --- Extraction ---

function parseStyleValue(style: string, property: string): number | null {
	const regex = new RegExp(property + ':\\s*([\\d.]+)(px|pt)');
	const match = style.match(regex);
	if (!match) return null;
	const value = parseFloat(match[1]);
	// px values are already in pixels; pt needs conversion
	return match[2] === 'pt' ? value * PT_TO_PX : value;
}

/**
 * Extract positioned blocks (text and images) from the page HTML.
 * Must be called before styledElementToHTML strips style attributes.
 */
export function extractPositionedBlocks(pageElement: HTMLElement): PositionedBlock[] {
	const blocks: PositionedBlock[] = [];
	const allElements = pageElement.querySelectorAll('*');

	for (const el of Array.from(allElements)) {
		const htmlEl = el as HTMLElement;
		const style = htmlEl.getAttribute?.('style') || '';

		if (!style.includes('position:absolute') || !style.includes('left:') || !style.includes('top:')) {
			continue;
		}

		const x = parseStyleValue(style, 'left');
		const y = parseStyleValue(style, 'top');
		const width = parseStyleValue(style, 'width');

		if (x === null || y === null) continue;

		const img = htmlEl.querySelector('img');
		if (img) {
			const imgWidth = img.width || parseStyleValue(img.getAttribute('style') || '', 'width') || 200;
			const imgHeight = img.height || parseStyleValue(img.getAttribute('style') || '', 'height') || 200;
			const src = img.getAttribute('src') || '';
			const mimeType = guessMimeFromSrc(src);

			blocks.push({
				x,
				y,
				width: width || imgWidth,
				height: imgHeight,
				type: 'image',
				imageSrc: src,
				imageMimeType: mimeType,
				imageWidth: imgWidth,
				imageHeight: imgHeight,
			});
		}
		else {
			const text = htmlEl.innerText?.trim();
			if (!text) continue;

			// Check element style, then walk up to body for inherited font-size
			const fontSizeMatch = style.match(/font-size:\s*([\d.]+)(px|pt)/);
			let fontSize = 16;
			if (fontSizeMatch) {
				fontSize = fontSizeMatch[2] === 'pt' ? parseFloat(fontSizeMatch[1]) * PT_TO_PX : parseFloat(fontSizeMatch[1]);
			}
			else {
				const bodyStyle = pageElement.querySelector('body')?.getAttribute('style') || '';
				const bodyFontMatch = bodyStyle.match(/font-size:\s*([\d.]+)(px|pt)/);
				if (bodyFontMatch) {
					fontSize = bodyFontMatch[2] === 'pt' ? parseFloat(bodyFontMatch[1]) * PT_TO_PX : parseFloat(bodyFontMatch[1]);
				}
			}

			// Estimate height from line count and font size
			const lineCount = text.split('\n').length;
			const estimatedHeight = lineCount * fontSize * 1.5;

			blocks.push({
				x,
				y,
				width: width || 300,
				height: estimatedHeight,
				type: 'text',
				textContent: text,
				fontSize,
			});
		}
	}

	return blocks;
}

function guessMimeFromSrc(src: string): string {
	if (src.includes('.png')) return 'image/png';
	if (src.includes('.jpg') || src.includes('.jpeg')) return 'image/jpeg';
	if (src.includes('.gif')) return 'image/gif';
	if (src.includes('.webp')) return 'image/webp';
	if (src.includes('.svg')) return 'image/svg+xml';
	if (src.includes('.bmp')) return 'image/bmp';
	return 'image/png';
}

/**
 * Extract ink strokes from InkML content for Excalidraw freedraw elements.
 */
export function extractInkStrokes(inkmlContent: string): InkStroke[] {
	if (!inkmlContent || inkmlContent.trim().length === 0) {
		return [];
	}

	try {
		const traces = getTracesWithBrushes(inkmlContent);
		return traces.map(trace => ({
			points: trace.coords.map(coord => [coord[0], coord[1]]),
			color: trace.brush.color,
			strokeWidth: trace.brush.width,
			opacity: 1 - trace.brush.transparency,
		}));
	}
	catch {
		return [];
	}
}

// --- Excalidraw JSON Generation ---

function randomSeed(): number {
	return Math.floor(Math.random() * 2 ** 31);
}

function makeBaseElement(
	type: string,
	x: number,
	y: number,
	width: number,
	height: number,
	index: string,
): ExcalidrawElement {
	return {
		id: genUid(16),
		type,
		x,
		y,
		width,
		height,
		angle: 0,
		strokeColor: '#000000',
		backgroundColor: 'transparent',
		fillStyle: 'solid',
		strokeWidth: 1,
		strokeStyle: 'solid',
		roughness: 0,
		opacity: 100,
		groupIds: [],
		frameId: null,
		index,
		roundness: null,
		seed: randomSeed(),
		version: 1,
		versionNonce: randomSeed(),
		isDeleted: false,
		boundElements: null,
		updated: Date.now(),
		link: null,
		locked: false,
	};
}

/**
 * Wrap text to fit within a given pixel width.
 * OneNote uses Calibri which is ~0.44 * fontSize per char.
 * Excalidraw fontFamily 2 (Helvetica) is ~0.43, close match.
 */
function wrapText(text: string, widthPx: number, fontSize: number): string {
	const charWidth = fontSize * 0.36;
	const maxChars = Math.max(1, Math.floor(widthPx / charWidth));

	const inputLines = text.split('\n');
	const outputLines: string[] = [];

	for (const line of inputLines) {
		if (line.length <= maxChars) {
			outputLines.push(line);
			continue;
		}
		const words = line.split(' ');
		let current = '';
		for (const word of words) {
			if (current.length === 0) {
				current = word;
			}
			else if (current.length + 1 + word.length <= maxChars) {
				current += ' ' + word;
			}
			else {
				outputLines.push(current);
				current = word;
			}
		}
		if (current.length > 0) {
			outputLines.push(current);
		}
	}

	return outputLines.join('\n');
}

function makeIndexString(i: number): string {
	// Excalidraw uses fractional indexing like "a0", "a1", etc.
	return 'a' + i.toString();
}

/**
 * Generate an Excalidraw JSON object from positioned blocks and ink strokes.
 */
export function generateExcalidrawJson(
	blocks: PositionedBlock[],
	strokes: InkStroke[],
): { json: Record<string, unknown>, files: Record<string, unknown> } {
	const elements: ExcalidrawElement[] = [];
	const files: Record<string, unknown> = {};
	let idx = 0;

	// Text elements
	for (const block of blocks) {
		if (block.type === 'text' && block.textContent) {
			const fontSize = (block.fontSize || 16) * FONT_SCALE;
			const lineHeight = 1.25;

			const el = makeBaseElement('text', block.x, block.y, block.width, block.height, makeIndexString(idx++));
			el.text = block.textContent;
			el.originalText = block.textContent;
			el.fontSize = fontSize;
			el.fontFamily = 2; // Helvetica — closest to OneNote's Calibri
			el.textAlign = 'left';
			el.verticalAlign = 'top';
			el.containerId = null;
			el.lineHeight = lineHeight;
			el.autoResize = false; // Fixed width — Excalidraw wraps text to fit
			elements.push(el);
		}
		else if (block.type === 'image' && block.imageData) {
			const fileId = genUid(16);
			const base64 = arrayBufferToBase64(block.imageData);
			const mimeType = block.imageMimeType || 'image/png';

			const el = makeBaseElement('image', block.x, block.y, block.width, block.height, makeIndexString(idx++));
			el.fileId = fileId;
			el.status = 'saved';
			el.scale = [1, 1];
			elements.push(el);

			files[fileId] = {
				mimeType,
				id: fileId,
				dataURL: `data:${mimeType};base64,${base64}`,
				created: Date.now(),
				lastRetrieved: Date.now(),
			};
		}
	}

	// Freedraw elements from ink strokes
	for (const stroke of strokes) {
		if (stroke.points.length === 0) continue;

		// Excalidraw freedraw uses points relative to the element's origin.
		// InkML coordinates are in a large space (thousands of units), scale down.
		const originX = stroke.points[0][0] * HIMETRIC_TO_PX;
		const originY = stroke.points[0][1] * HIMETRIC_TO_PX;

		const relativePoints = stroke.points.map(p => [
			p[0] * HIMETRIC_TO_PX - originX,
			p[1] * HIMETRIC_TO_PX - originY,
		]);

		// Calculate bounding box for width/height
		let maxX = 0, maxY = 0;
		for (const p of relativePoints) {
			maxX = Math.max(maxX, Math.abs(p[0]));
			maxY = Math.max(maxY, Math.abs(p[1]));
		}

		const el = makeBaseElement('freedraw', originX, originY, maxX, maxY, makeIndexString(idx++));
		el.strokeColor = stroke.color;
		el.strokeWidth = Math.max(0.5, stroke.strokeWidth * HIMETRIC_TO_PX * 0.15);
		el.opacity = Math.round(stroke.opacity * 100);
		el.points = relativePoints;
		el.pressures = stroke.points.map(() => 0.5);
		el.simulatePressure = false;
		el.lastCommittedPoint = relativePoints[relativePoints.length - 1] || [0, 0];
		elements.push(el);
	}

	const json = {
		type: 'excalidraw',
		version: 2,
		source: 'obsidian-importer',
		elements,
		appState: {
			gridSize: 20,
			gridStep: 5,
			viewBackgroundColor: '#ffffff',
		},
		files,
	};

	return { json, files };
}

// --- Serialization ---

/**
 * Serialize Excalidraw data into the .excalidraw.md format expected by the Obsidian Excalidraw plugin.
 */
export function serializeExcalidrawFile(data: { json: Record<string, unknown>, files: Record<string, unknown> }): string {
	const { json } = data;
	const elements = (json.elements || []) as ExcalidrawElement[];

	// Collect searchable text from text elements
	const textLines: string[] = [];
	for (const el of elements) {
		if (el.type === 'text' && el.text) {
			textLines.push(String(el.text) + ' ^' + el.id);
			textLines.push('');
		}
	}

	const textSection = textLines.length > 0 ? textLines.join('\n') : '';
	const jsonStr = JSON.stringify(json, null, '\t');

	return [
		'---',
		'excalidraw-plugin: parsed',
		'---',
		'',
		'# Excalidraw Data',
		'',
		'## Text Elements',
		textSection,
		'',
		'## Drawing',
		'```json',
		jsonStr,
		'```',
		'',
		'%%',
	].join('\n');
}
