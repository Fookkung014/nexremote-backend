/**
 * Demo stream renderer — generates a simulated remote desktop
 * (Windows-style screen with animated usage + mouse cursor) as PNG.
 * Lets the web UI exercise full remote-control features with no agent.
 */
const { encodePNG } = require('./png');

const W = 960;
const H = 600;
const CURSOR_W = 14;
const CURSOR_H = 20;

// Palette
const COLORS = {
  bg: [16, 24, 39],
  taskbar: [7, 12, 22],
  card: [23, 37, 60],
  cardBorder: [43, 60, 92],
  title: [226, 232, 240],
  body: [148, 163, 184],
  azure: [51, 119, 255],
  azureDark: [133, 77, 255],
  emerald: [52, 211, 153],
  amber: [251, 191, 36],
  rose: [251, 113, 133],
  cyan: [56, 189, 248],
  white: [255, 255, 255]
};

function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function stringHash(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) | 0;
  }
  return hash >>> 0;
}

class Canvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = Buffer.alloc(width * height * 4);
    // transparent default
  }

  fillRect(x, y, w, h, color) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.floor(x + w));
    const y1 = Math.min(this.height, Math.floor(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const i = (py * this.width + px) * 4;
        this.data[i] = color[0];
        this.data[i + 1] = color[1];
        this.data[i + 2] = color[2];
        this.data[i + 3] = 255;
      }
    }
  }

  roundRect(x, y, w, h, r, color) {
    this.fillRect(x + r, y, w - r * 2, h, color);
    this.fillRect(x, y + r, w, h - r * 2, color);
    // corners
    this.fillCircleQuadrant(x + r, y + r, r, 0, color);
    this.fillCircleQuadrant(x + w - r, y + r, r, 1, color);
    this.fillCircleQuadrant(x + w - r, y + h - r, r, 2, color);
    this.fillCircleQuadrant(x + r, y + h - r, r, 3, color);
  }

  fillCircleQuadrant(cx, cy, r, quadrant, color) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const inQ =
          (quadrant === 0 && dx >= 0 && dy >= 0) ||
          (quadrant === 1 && dx <= 0 && dy >= 0) ||
          (quadrant === 2 && dx <= 0 && dy <= 0) ||
          (quadrant === 3 && dx >= 0 && dy <= 0);
        if (!inQ) continue;
        const px = Math.floor(cx + dx);
        const py = Math.floor(cy + dy);
        if (px < 0 || py < 0 || px >= this.width || py >= this.height) continue;
        const i = (py * this.width + px) * 4;
        this.data[i] = color[0];
        this.data[i + 1] = color[1];
        this.data[i + 2] = color[2];
        this.data[i + 3] = 255;
      }
    }
  }

  drawCircle(cx, cy, r, color) {
    let x = r;
    let y = 0;
    let err = 1 - r;
    while (x >= y) {
      const plot = (px, py) => {
        if (px < 0 || py < 0 || px >= this.width || py >= this.height) return;
        const i = (py * this.width + px) * 4;
        this.data[i] = color[0];
        this.data[i + 1] = color[1];
        this.data[i + 2] = color[2];
        this.data[i + 3] = 255;
      };
      plot(cx + x, cy + y); plot(cx - x, cy + y);
      plot(cx + x, cy - y); plot(cx - x, cy - y);
      plot(cx + y, cy + x); plot(cx - y, cy + x);
      plot(cx + y, cy - x); plot(cx - y, cy - x);
      y++;
      if (err < 0) {
        err += 2 * y + 1;
      } else {
        x--;
        err += 2 * (y - x) + 1;
      }
    }
  }

  text(str, x, y, color, size, bold) {
    // 3x5 bitmap font (uppercase + digits + basic punctuation)
    const glyphs = require('./font');
    let cx = x;
    for (const ch of String(str).toUpperCase()) {
      const glyph = glyphs[ch] || glyphs[' '];
      for (let row = 0; row < 5; row++) {
        for (let col = 0; col < 3; col++) {
          if (glyph[row][col]) {
            const px = Math.floor(cx + col * size);
            const py = Math.floor(y + row * size);
            this.fillRect(px, py, size, size, color);
          }
        }
      }
      cx += (3 + (bold ? 1 : 1)) * size;
    }
  }

  textW(str, x, y, color, size, bold) {
    // Proportional-ish helper: simple spacing without bold spacing
    const glyphs = require('./font');
    let cx = x;
    for (const ch of String(str).toUpperCase()) {
      const glyph = glyphs[ch] || glyphs[' '];
      for (let row = 0; row < 5; row++) {
        for (let col = 0; col < 3; col++) {
          if (glyph[row][col]) {
            this.fillRect(Math.floor(cx + col * size), Math.floor(y + row * size), size, size, color);
          }
        }
      }
      cx += 3 * size;
    }
  }

  textW2(str, x, y, color, size) {
    const glyphs = require('./font');
    let cx = x;
    for (const ch of String(str).toUpperCase()) {
      const glyph = glyphs[ch] || glyphs[' '];
      for (let row = 0; row < 5; row++) {
        for (let col = 0; col < 3; col++) {
          if (glyph[row][col]) {
            this.fillRect(Math.floor(cx + col * size), Math.floor(y + row * size), size, size, color);
          }
        }
      }
      cx += 3.2 * size;
    }
  }

  textWidth(str, size) {
    return str.length * 3 * size;
  }

  progressBar(x, y, w, h, pct, color) {
    this.roundRect(x, y, w, h, h / 2, [45, 55, 72]);
    const fillW = Math.max(h, Math.floor((w - 4) * pct));
    if (fillW > 0) this.roundRect(x + 2, y + 2, fillW, h - 4, (h - 4) / 2, color);
  }

  cursor(x, y) {
    // pixel-art arrow
    const shape = [
      'X.............',
      'XX............',
      'XXX...........',
      'XXXX..........',
      'XXXXX.........',
      'XXXXXX........',
      'XXXXXXX.......',
      'XXXXXXXX......',
      'XXXXXXXXX.....',
      'XXXXXXXXXX....',
      'XXXXXXXXXXXXXXXXXXX',
      'XXXXXXXXXXXXX......',
      'XXXXXXXXX..........',
      'XXXXXXX............',
      'XXXXX..............',
      'XXX................',
      'X..................'
    ];
    for (let row = 0; row < shape.length; row++) {
      for (let col = 0; col < shape[row].length; col++) {
        if (shape[row][col] === 'X') {
          this.fillRect(Math.floor(x) + col, Math.floor(y) + row, 1, 1, COLORS.white);
        }
      }
    }
  }
}

let rng = null;

function hashRand(seed) {
  return mulberry32(seed ^ 0x9e3779b9);
}

function renderFrame(deviceName, deviceSeed, t = 0, cpuPercent = 30) {
  const frameCount = Math.floor(t);
  const rand = hashRand(deviceSeed + frameCount);

  const canvas = new Canvas(W, H);

  // Background wallpaper (dark gradient blocks)
  for (let y = 0; y < H; y++) {
    const shade = 14 + Math.floor((y / H) * 14);
    canvas.fillRect(0, y, W, 1, [shade, shade + 6, shade + 18]);
  }
  // subtle diagonal accents
  for (let i = 0; i < 6; i++) {
    const x = (i * 170 + frameCount * 0.2) % (W * 1.5);
    canvas.fillRect(Math.floor(x), 0, 60, H, [24 + i * 3, 34 + i * 3, 58 + i * 4]);
  }

  // ---- Window 1: system stats ----
  canvas.roundRect(60, 40, 390, 260, 14, COLORS.card);
  canvas.roundRect(60, 40, 390, 34, 14, COLORS.cardBorder);
  canvas.fillRect(60, 54, 390, 20, COLORS.cardBorder);
  canvas.textW2('SYSTEM MONITOR', 76, 49, COLORS.title, 4);
  canvas.fillCircleQuadrant(392, 58, 5, 2, COLORS.rose); // close btn

  const cpu = Math.round(cpuPercent + Math.sin(t / 1.7) * 8 + rand() * 4);
  const mem = 4 + Math.round(6 * (0.55 + 0.1 * Math.sin(t / 5)));
  canvas.text('CPU', 80, 96, COLORS.body, 5);
  canvas.text(`${cpu}%`, 82, 116, COLORS.white, 6, true);
  canvas.progressBar(80, 148, 340, 14, cpu / 100, sqlColor(cpu));
  canvas.text('MEM', 80, 182, COLORS.body, 5);
  canvas.text(`${mem} GB`, 82, 202, COLORS.white, 6, true);
  canvas.progressBar(80, 234, 340, 14, mem / 16, COLORS.azure);

  // ---- Window 2: fake terminal ----
  canvas.roundRect(500, 40, 400, 260, 14, [8, 12, 20]);
  canvas.roundRect(500, 40, 400, 34, 14, [20, 28, 44]);
  canvas.fillRect(500, 54, 400, 20, [20, 28, 44]);
  canvas.textW2('AGENT TERMINAL', 516, 49, COLORS.title, 4);

  const terminalLines = [
    `> AGENT ONLINE · ${'0'.repeat(4)}${frameCount % 10000}`,
    '> HEARTBEAT OK  5S',
    '> AES-256 ENCRYPTED',
    '> STREAM 30 FPS',
    '> LATENCY 12MS',
    '> READY FOR INPUT'
  ];
  terminalLines.forEach((line, idx) => {
    canvas.text(line, 524, 96 + idx * 30, idx === 0 ? COLORS.emerald : COLORS.body, 4);
  });

  // moving scan line
  canvas.fillRect(500, 250 + Math.floor((frameCount * 1.4) % 40), 400, 2, COLORS.azure);

  // ---- Window 3: file explorer (bottom) ----
  canvas.roundRect(60, 340, 400, 210, 14, COLORS.card);
  canvas.roundRect(60, 340, 400, 34, 14, COLORS.cardBorder);
  canvas.fillRect(60, 354, 400, 20, COLORS.cardBorder);
  canvas.textW2('FILE EXPLORER', 76, 349, COLORS.title, 4);

  const files = [
    ['DOCS', '128 MB'],
    ['REPORTS.Q3', '2.4 GB'],
    ['BACKUP.ZIP', '8.1 GB'],
    ['REMOTEAGENT.EXE', '48 MB'],
    ['SCREENSHOT_01.PNG', '1.2 MB'],
    ['CONFIG.JSON', '12 KB']
  ];
  files.slice(0, 5).forEach(([name, size], idx) => {
    const y = 392 + idx * 30;
    canvas.fillRect(76, y, 28, 18, [35, 47, 70]);
    canvas.text(name, 118, y + 2, COLORS.body, 4);
    canvas.text(size, 320, y + 2, COLORS.slate6 || [100, 116, 139], 4);
  });

  // ---- Window 4: session info (bottom right) ----
  canvas.roundRect(500, 340, 400, 210, 14, COLORS.card);
  canvas.roundRect(500, 340, 400, 34, 14, COLORS.cardBorder);
  canvas.fillRect(500, 354, 400, 20, COLORS.cardBorder);
  canvas.textW2('REMOTE SESSION', 516, 349, COLORS.title, 4);

  canvas.text('DEVICE', 524, 396, COLORS.body, 4);
  canvas.text(deviceName.padEnd(18, ' ').slice(0, 18), 524, 426, COLORS.white, 5, true);
  canvas.fillCircleQuadrant(800, 407, 6, 0, COLORS.emerald);
  canvas.text('UPTIME', 524, 462, COLORS.body, 4);
  const mins = Math.floor(frameCount / 60);
  canvas.text(`00:${String(mins).padStart(2, '0')}`, 524, 492, COLORS.white, 5, true);
  const samples = [];
  for (let i = 1; i <= 24; i++) {
    samples.push(28 + Math.round(40 * Math.abs(Math.sin(t / 2 + i * 0.7))));
  }
  samples.forEach((v, i) => {
    canvas.fillRect(600 + i * 12, 470 + (66 - v), 8, 20, i === samples.length - 1 ? COLORS.cyan : COLORS.azure);
  });

  // ---- Taskbar ----
  canvas.fillRect(0, H - 46, W, 46, COLORS.taskbar);
  canvas.fillRect(0, H - 47, W, 1, [40, 55, 85]);
  canvas.roundRect(16, H - 38, 52, 30, 8, COLORS.azure);
  canvas.text('WIN', 22, H - 31, COLORS.white, 4);
  canvas.roundRect(82, H - 38, 66, 30, 8, [35, 47, 70]);
  canvas.text('PC', 102, H - 31, COLORS.white, 4);
  canvas.roundRect(162, H - 38, 66, 30, 8, [35, 47, 70]);
  canvas.text('DOC', 178, H - 31, COLORS.white, 4);
  // clock
  const secs = frameCount % 60;
  const clock = `14:${String(secs).padStart(2, '0')}`;
  canvas.text(clock, 856, H - 34, COLORS.white, 5, true);

  // ---- Mouse cursor ----
  const cursorX = 340 + 220 * Math.sin(t / 5);
  const cursorY = 180 + 160 * Math.cos(t / 6.3);
  canvas.cursor(cursorX, cursorY);

  const png = encodePNG(W, H, canvas.data);
  return { png, cpuPercent: cpu, memUsedGB: mem };
}

function sqlColor(pct) {
  if (pct < 40) return COLORS.emerald;
  if (pct < 70) return COLORS.amber;
  return COLORS.rose;
}

/**
 * Create a frame generator for a demo device.
 * @returns {{ deviceId: string, frame: () => { dataUrl: string, cpuPercent: number, memUsedGB: number, latencyMs: number } }}
 */
function createDemoDevice(seed) {
  const name = `REC${String(seed).padStart(2, '0')}`;
  let lastFrame = null;
  let lastTime = 0;
  const rand = mulberry32(stringHash(name) ^ 0xdeadbeef);
  const latencyMs = 8 + Math.floor(rand() * 30);

  function frame() {
    const now = Date.now();
    const t = now / 1000;
    const { png, cpuPercent, memUsedGB } = renderFrame(name, stringHash(name), t);
    lastFrame = `data:image/png;base64,${png.toString('base64')}`;
    const elapsed = now - lastTime;
    lastTime = now;
    const fps = Math.min(30, Math.max(12, Math.round(1000 / elapsed) || 30));
    return {
      frame: lastFrame,
      stats: { fps, latencyMs, cpuPercent, memUsedGB, timestamp: now }
    };
  }

  return { deviceId: `demo-${name}`, name, latencyMs, frame };
}

module.exports = { createDemoDevice, renderFrame, W, H };
