import {
  CARD_HEIGHT,
  CARD_PLATE_HEIGHT,
  CARD_WIDTH,
  cardLines,
  formatCardTitle,
  type PhotoMeta,
} from "@/lib/journal";

/**
 * Trip card compositor — takes a captured WebGL frame and prints the
 * roadbook plate onto it: route, distance, peak speed, conditions, position
 * and driver. The plate is drawn in the same language as the HUD (amber
 * rules, tracked small caps, tabular figures) so a card and the instrument
 * cluster look like they came from the same machine.
 */

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const scale = Math.max(w / image.width, h / image.height);
  const dw = image.width * scale;
  const dh = image.height * scale;
  ctx.drawImage(image, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function drawVignette(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const gradient = ctx.createRadialGradient(w / 2, h * 0.46, h * 0.2, w / 2, h * 0.5, h * 0.92);
  gradient.addColorStop(0, "rgba(0,0,0,0)");
  gradient.addColorStop(1, "rgba(8,12,11,0.52)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, w, h);
}

function drawCornerMarks(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const inset = 34;
  const len = 46;
  ctx.strokeStyle = "rgba(255,224,182,0.72)";
  ctx.lineWidth = 3;
  const corners: [number, number, number, number][] = [
    [inset, inset, 1, 1],
    [w - inset, inset, -1, 1],
    [inset, h - inset, 1, -1],
    [w - inset, h - inset, -1, -1],
  ];
  for (const [x, y, sx, sy] of corners) {
    ctx.beginPath();
    ctx.moveTo(x + sx * len, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + sy * len);
    ctx.stroke();
  }
}

function tracked(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, spacing = 3) {
  let cursor = x;
  for (const char of text) {
    ctx.fillText(char, cursor, y);
    cursor += ctx.measureText(char).width + spacing;
  }
  return cursor;
}

export type ComposeOptions = {
  /** data URL of the captured frame */
  frame: string;
  meta: PhotoMeta;
};

export async function composeTripCard(options: ComposeOptions): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) return options.frame;

  const { meta } = options;
  const areaH = CARD_HEIGHT - CARD_PLATE_HEIGHT;

  // background plate first, so a failed frame still yields a card
  ctx.fillStyle = "#0E1211";
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  try {
    await (document as Document & { fonts?: FontFaceSet }).fonts?.ready;
    const image = await loadImage(options.frame);
    drawCover(ctx, image, 0, 0, CARD_WIDTH, areaH);
    const grade = ctx.createLinearGradient(0, 0, CARD_WIDTH, areaH);
    grade.addColorStop(0, "rgba(255,178,92,0.12)");
    grade.addColorStop(0.55, "rgba(255,178,92,0.02)");
    grade.addColorStop(1, "rgba(14,18,17,0.22)");
    ctx.fillStyle = grade;
    ctx.fillRect(0, 0, CARD_WIDTH, areaH);
    drawVignette(ctx, CARD_WIDTH, areaH);
    drawCornerMarks(ctx, CARD_WIDTH, areaH);
  } catch {
    // frame unavailable — the plate still reads as a proper card
    ctx.fillStyle = "#141A18";
    ctx.fillRect(0, 0, CARD_WIDTH, areaH);
  }

  // ---- roadbook plate -------------------------------------------------
  ctx.fillStyle = "#0E1211";
  ctx.fillRect(0, areaH, CARD_WIDTH, CARD_PLATE_HEIGHT);
  ctx.fillStyle = "#FFB25C";
  ctx.fillRect(0, areaH, CARD_WIDTH, 3);

  ctx.textBaseline = "alphabetic";

  // wordmark + title
  ctx.fillStyle = "rgba(232,226,212,0.55)";
  ctx.font = '600 15px "IBM Plex Mono", monospace';
  tracked(ctx, "MERIDIAN // GRAND TOUR · TRIP CARD", 56, areaH + 52, 3.4);

  ctx.fillStyle = "#E8E2D4";
  ctx.font = '800 52px "Bricolage Grotesque", system-ui, sans-serif';
  ctx.fillText(formatCardTitle(meta), 56, areaH + 116);

  // two-column data grid
  const lines = cardLines(meta);
  const colX = [56, 470, 884];
  const rowY = [areaH + 186, areaH + 236];
  let index = 0;
  for (const line of lines) {
    const col = line.wide ? 0 : index % 3;
    const row = Math.floor(index / 3) % 2;
    const x = line.wide ? 56 : colX[col];
    const y = rowY[row] + (line.wide ? 0 : 0);
    ctx.fillStyle = "rgba(232,226,212,0.5)";
    ctx.font = '600 12px "IBM Plex Mono", monospace';
    tracked(ctx, line.label.toUpperCase(), x, y, 2.6);
    ctx.fillStyle = "#FFE0B6";
    ctx.font = '500 21px "IBM Plex Mono", monospace';
    ctx.fillText(line.value, x, y + 30);
    index++;
  }

  // footer rule + mark
  ctx.fillStyle = "rgba(255,178,92,0.32)";
  ctx.fillRect(56, CARD_HEIGHT - 52, CARD_WIDTH - 112, 1);
  ctx.fillStyle = "rgba(232,226,212,0.45)";
  ctx.font = '500 13px "IBM Plex Mono", monospace';
  tracked(ctx, "DRIVE LOGGED · ROADTRIP & SOCIAL COMPANION", 56, CARD_HEIGHT - 22, 2.8);
  const stamp = `${meta.clock} · ${meta.weather.toUpperCase()}`;
  ctx.textAlign = "right";
  tracked(ctx, stamp, CARD_WIDTH - 56 - stamp.length * 9, CARD_HEIGHT - 22, 2.4);
  ctx.textAlign = "left";

  return canvas.toDataURL("image/jpeg", 0.9);
}
