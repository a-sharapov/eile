import type { Heatmap } from '#lib/replay.ts';

export type Layer = 'clicks' | 'moves' | 'depth';

// От холодного к горячему. Те же остановки используются в легенде.
const _STOPS = [
  [42, 84, 235],
  [0, 187, 218],
  [93, 215, 136],
  [255, 202, 44],
  [242, 51, 36],
] as const;

export var spectrum = _STOPS.map((_) => `rgb(${_.join(' ')})`).join(', ');

const _color = (index: number) => {
  const x = (index * (_STOPS.length - 1)) / 255;
  const i = Math.min(_STOPS.length - 2, Math.floor(x));
  return _STOPS[i]!.map((n, channel) =>
    Math.round(n + (x - i) * (_STOPS[i + 1]![channel]! - n))
  );
};
const _palette = Array.from({ length: 256 }, (_, i) => _color(i));

// Растр ограничен независимо от высоты сайта. Радиус пятна в исходном
// документе одинаков по обеим осям. Для всех точек достаточно одного штампа.
export var paint = (
  canvas: HTMLCanvasElement,
  data: Heatmap,
  layer: 'clicks' | 'moves',
  width: number,
  height: number
): void => {
  canvas.width = Math.min(800, width);
  canvas.height = Math.max(
    1,
    Math.min(3200, Math.round((height * canvas.width) / width))
  );
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const channel = layer === 'clicks' ? 1 : 2;
  const max = data.cells.reduce(
    (highest, cell) => Math.max(highest, cell[channel]),
    0
  );
  if (context && max) {
    const radius = Math.max(26, Math.round(canvas.width / 22));
    const ry = Math.max(
      1,
      (radius * canvas.height * width) / (canvas.width * height)
    );
    const stamp = document.createElement('canvas');
    stamp.width = stamp.height = 2 * radius;
    const brush = stamp.getContext('2d')!;
    const fade = brush.createRadialGradient(
      radius,
      radius,
      0,
      radius,
      radius,
      radius
    );
    fade.addColorStop(0, 'black');
    fade.addColorStop(0.35, 'rgb(0 0 0 / 0.65)');
    fade.addColorStop(1, 'transparent');
    brush.fillStyle = fade;
    brush.fillRect(0, 0, stamp.width, stamp.height);
    data.cells.forEach((cell) => {
      const value = cell[channel];
      if (value) {
        const cx =
          (((cell[0] % data.columns) + 0.5) * canvas.width) / data.columns;
        const cy =
          ((Math.floor(cell[0] / data.columns) + 0.5) * canvas.height) /
          data.rows;
        context.globalAlpha = Math.sqrt(value / max);
        context.drawImage(stamp, cx - radius, cy - ry, radius * 2, ry * 2);
      }
    });
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const bytes = pixels.data;
    for (let at = 0; at < bytes.length; at += 4) {
      const density = bytes[at + 3]!;
      if (density) {
        const color = _palette[density]!;
        bytes[at] = color[0]!;
        bytes[at + 1] = color[1]!;
        bytes[at + 2] = color[2]!;
        bytes[at + 3] = 220 * Math.sqrt(density / 255);
      }
    }
    context.putImageData(pixels, 0, 0);
  }
};
