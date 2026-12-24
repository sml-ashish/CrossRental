/**
 * The crane silhouette and the map's marker artwork.
 *
 * The silhouette is one hand-drawn path, reused as the hero illustration on the
 * discovery card. The map itself does not use it: at map scale a crane shape is
 * unreadable, so a pin is a capacity pill — a status dot and the tonnage — which
 * is the thing being searched for. A cluster is the same pill, stacked, with a count.
 *
 * Everything is inline SVG rather than a PNG: the pin carries the crane's status
 * colour, so a raster would need a variant per state plus a 2x copy and would
 * still soften on a 3x screen.
 */

/** Tracks, body, cab, counterweight, lattice boom, hanging hook line. */
export const CRANE_PATH = [
  "M5 34 H31 V38 H5 Z",
  "M8 22 H26 V34 H8 Z",
  "M10 15 H20 V22 H10 Z",
  "M2 24 H8 V32 H2 Z",
  "M20 22 L32 2 L35 4 L23 24 Z",
  "M32.6 4 H33.6 V15 H32.6 Z",
].join(" ");

export const CRANE_VIEWBOX = {
  width: 36,
  height: 40,
  /** Bottom centre of the tracks — where the marker's position lands. */
  anchorX: 18,
  anchorY: 38,
} as const;

import { craneFill as statusFill } from "@/lib/craneStatus";
import { formatCapacityT } from "@/lib/format";

/**
 * The pin artwork reads its status colour and word from `lib/craneStatus`, the
 * same definition the list and the forms use. Re-exported here for callers that
 * already import the glyph helpers.
 */
export { craneFill, craneStatusLabel } from "@/lib/craneStatus";

export interface MarkerArtwork {
  html: string;
  width: number;
  height: number;
  /** Distance from the artwork's top edge to the point that sits on the map. */
  anchorY: number;
}

/**
 * A crane pin: `● 220 T` in a rounded pill with a short tail.
 *
 * The tail is part of the outline rather than a separate triangle, so the border
 * runs unbroken around the whole shape. A selected pin inverts to white with a
 * cool outline and grows a step — the same treatment the selected list row gets.
 */
export function cranePillSvg(
  status: string,
  capacityT: number,
  selected = false,
): MarkerArtwork {
  const label = formatCapacityT(capacityT);
  const height = selected ? 30 : 26;
  const fontSize = selected ? 12 : 11;
  const dotR = selected ? 4 : 3.5;
  const textWidth = label.length * fontSize * 0.62;
  const width = Math.round(10 + dotR * 2 + 6 + textWidth + 11);

  const r = height / 2;
  const cx = width / 2;
  const tailW = 5;
  const tailH = 5;

  const outline = [
    `M ${r} 0`,
    `H ${width - r}`,
    `A ${r} ${r} 0 0 1 ${width} ${r}`,
    `V ${height - r}`,
    `A ${r} ${r} 0 0 1 ${width - r} ${height}`,
    `H ${cx + tailW}`,
    `L ${cx} ${height + tailH}`,
    `L ${cx - tailW} ${height}`,
    `H ${r}`,
    `A ${r} ${r} 0 0 1 0 ${height - r}`,
    `V ${r}`,
    `A ${r} ${r} 0 0 1 ${r} 0`,
    "Z",
  ].join(" ");

  const fill = selected ? "#ffffff" : "#202223";
  const border = selected ? "#9db8ff" : "#3a3d42";
  const ink = selected ? "#14151a" : "#f2f3f4";
  const dotX = 10 + dotR;
  const textX = dotX + dotR + 6;

  const html =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height + tailH}" ` +
    `viewBox="0 0 ${width} ${height + tailH}" aria-hidden="true">` +
    `<path d="${outline}" fill="${fill}" stroke="${border}" stroke-width="1.5" stroke-linejoin="round"/>` +
    `<circle cx="${dotX}" cy="${r}" r="${dotR}" fill="${statusFill(status)}"/>` +
    `<text x="${textX}" y="${r}" dominant-baseline="central" font-family="system-ui, sans-serif" ` +
    `font-size="${fontSize}" font-weight="600" fill="${ink}">${label}</text>` +
    `</svg>`;

  return { html, width, height: height + tailH, anchorY: height + tailH };
}

/**
 * A cluster: `12 cranes` in the pin's own pill, with a second pill peeking out
 * behind it so it reads as a stack of pins rather than a different kind of
 * thing. Same dark fill, border and tail as a crane pin; the tail's tip is the
 * cluster's position. At cluster zoom the question is "how many", so the count
 * is the boldest thing on it.
 */
export function craneClusterSvg(count: number): MarkerArtwork {
  const height = 28;
  const tailW = 5;
  const tailH = 5;
  /** How far the back pill shows above the front one. */
  const stack = 4;
  const countSize = 13;
  const wordSize = 11;
  const word = count === 1 ? "crane" : "cranes";
  const countW = String(count).length * countSize * 0.64;
  const wordW = word.length * wordSize * 0.56;
  const width = Math.round(12 + countW + 5 + wordW + 12);
  const r = height / 2;
  const cx = width / 2;
  const top = stack;
  const bottom = top + height;

  const outline = [
    `M ${r} ${top}`,
    `H ${width - r}`,
    `A ${r} ${r} 0 0 1 ${width} ${top + r}`,
    `A ${r} ${r} 0 0 1 ${width - r} ${bottom}`,
    `H ${cx + tailW}`,
    `L ${cx} ${bottom + tailH}`,
    `L ${cx - tailW} ${bottom}`,
    `H ${r}`,
    `A ${r} ${r} 0 0 1 0 ${top + r}`,
    `A ${r} ${r} 0 0 1 ${r} ${top}`,
    "Z",
  ].join(" ");

  const totalH = bottom + tailH;
  const html =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${totalH}" ` +
    `viewBox="0 0 ${width} ${totalH}" aria-hidden="true" ` +
    `style="overflow:visible;filter:drop-shadow(0 2px 4px rgba(0,0,0,0.35))">` +
    `<rect x="5" y="0" width="${width - 10}" height="${height}" rx="${r - 2}" ` +
    `fill="#2a2c30" stroke="#3a3d42" stroke-width="1.5"/>` +
    `<path d="${outline}" fill="#202223" stroke="#3a3d42" stroke-width="1.5" stroke-linejoin="round"/>` +
    `<text y="${top + r}" dominant-baseline="central" font-family="system-ui, sans-serif">` +
    `<tspan x="12" font-size="${countSize}" font-weight="700" fill="#ffffff">${count}</tspan>` +
    `<tspan dx="5" font-size="${wordSize}" font-weight="500" fill="#a3a7ad">${word}</tspan>` +
    `</text>` +
    `</svg>`;

  return { html, width, height: totalH, anchorY: totalH };
}
