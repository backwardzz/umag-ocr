import { cloneElement, Component, type ReactElement } from 'react';

/**
 * Волна из цветных точек: проходит по блоку, когда поменялось его состояние, — старое содержимое
 * распадается, под ним остаётся новое. Включается только на событии, в покое ничего не рисует.
 */
export type WaveTone = 'ok' | 'bad';

const DURATION = 1050;
const STEP = 5;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const TONES: Record<WaveTone, number[][]> = {
  ok: [[255, 170, 92], [255, 112, 124], [190, 104, 240], [112, 112, 255], [84, 160, 250]],
  bad: [[255, 206, 120], [255, 160, 84], [246, 112, 92], [214, 84, 120], [150, 84, 170]],
};
const palette = (tone: WaveTone) => Array.from({ length: 24 }, (_, n) => {
  const t = (n / 24) * 4;
  const i = Math.floor(t);
  return `rgb(${TONES[tone][i].map((v, j) => Math.round(v + (TONES[tone][i + 1][j] - v) * (t - i))).join(',')})`;
});
const clamp = (v: number) => Math.max(0, Math.min(1, v));

/** Фильтр, который рвёт текст на цветные полоски под гребнем волны */
function ensureFilter() {
  if (document.getElementById('wave-tear')) return;
  document.body.insertAdjacentHTML('beforeend', `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><filter id="wave-tear" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency=".004 .21" numOctaves="1" seed="4"/>
    <feDisplacementMap in="SourceGraphic" scale="34" xChannelSelector="R" yChannelSelector="A" result="d"/>
    <feColorMatrix in="d" values="1 0 0 0 0 0 .35 0 0 0 0 0 0 0 0 0 0 0 1 0"/><feOffset dx="5" result="r"/>
    <feColorMatrix in="d" values="0 0 0 0 0 0 .65 0 0 0 0 0 1 0 0 0 0 0 1 0"/><feOffset dx="-5" result="b"/>
    <feBlend in="r" in2="b" mode="screen"/></filter></svg>`);
}

/** Запускает волну над el; before — копия блока до изменения. Возвращает функцию, которая сразу всё убирает. */
function play(el: HTMLElement, before: HTMLElement, height: number, tone: WaveTone, from: number): () => void {
  ensureFilter();
  const cs = getComputedStyle(el);
  const bg = cs.backgroundColor === 'rgba(0, 0, 0, 0)' ? 'var(--surface)' : cs.backgroundColor;
  el.style.minHeight = `${height}px`;
  const W = el.offsetWidth;
  const H = Math.max(height, el.offsetHeight);

  const box = document.createElement('div');
  box.className = 'wave';
  box.setAttribute('aria-hidden', 'true');
  box.inert = true;
  Object.assign(box.style, { left: `${el.offsetLeft}px`, top: `${el.offsetTop}px`, width: `${W}px`, height: `${H}px`, borderRadius: cs.borderRadius });
  const tear = before.cloneNode(true) as HTMLElement;
  for (const c of [before, tear]) { c.style.background = bg; c.style.height = `${height}px`; }
  tear.style.filter = 'url(#wave-tear)';
  const canvas = document.createElement('canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  box.append(before, tear, canvas);
  el.after(box);

  let raf = 0;
  const stop = () => { cancelAnimationFrame(raf); box.remove(); el.style.minHeight = ''; };
  const ctx = canvas.getContext('2d');
  if (!ctx) { stop(); return () => {}; }
  ctx.scale(dpr, dpr);

  const ox = W * from;
  const oy = H / 2;
  const far = Math.hypot(Math.max(ox, W - ox), oy);
  const band = Math.max(110, far * 0.62);
  const colors = palette(tone);
  const cells: { x: number; y: number; d: number; t: number; edge: number }[] = [];
  for (let j = 0; j * STEP < H; j++) {
    for (let i = 0; i * STEP < W; i++) {
      const x = i * STEP + STEP / 2;
      const y = j * STEP + STEP / 2;
      // Лёгкая неровность, чтобы фронт не был идеальным кругом
      const bend = Math.sin(x * 0.021 + y * 0.013) * 0.09 + Math.sin(y * 0.034 - x * 0.009) * 0.07;
      cells.push({ x, y, d: Math.hypot(x - ox, y - oy) + bend * band, t: BAYER[(j % 4) * 4 + (i % 4)] * 0.8, edge: Math.min(x, y, W - x, H - y) });
    }
  }
  const mask = (node: HTMLElement, stops: string) => {
    const v = `radial-gradient(circle at ${ox}px ${oy}px, ${stops})`;
    node.style.setProperty('-webkit-mask-image', v);
    node.style.setProperty('mask-image', v);
  };
  const px = (v: number) => `${Math.max(0, v)}px`;

  const draw = (p: number) => {
    const run = Math.min(1, p / 0.74);
    const front = run * (far + band * 1.15);
    const c = front - band * 0.45;
    mask(before, `transparent ${px(c)}, #000 ${px(c + band * 0.22)}`);
    mask(tear, `transparent ${px(c - band * 0.42)}, #000 ${px(c - band * 0.12)}, #000 ${px(front - band * 0.12)}, transparent ${px(front + 2)}`);
    before.style.visibility = tear.style.visibility = run >= 1 ? 'hidden' : '';
    const rim = clamp((p - 0.4) / 0.25) * clamp(1 - (p - 0.62) / 0.38);
    ctx.clearRect(0, 0, W, H);
    for (const cell of cells) {
      const u = (front - cell.d) / band;
      let power = u > 0 && u < 1 ? Math.sin(Math.PI * u ** 0.72) ** 1.15 * 0.92 : 0;
      let hue = u;
      if (rim && cell.edge < 26 && cell.d < front) {
        const e = rim * (1 - cell.edge / 26) ** 1.6 * 1.05;
        if (e > power) { power = e; hue = ((cell.x / W) * 0.6 + (cell.y / H) * 0.4 + p * 0.5) % 1; }
      }
      if (power <= cell.t) continue;
      ctx.globalAlpha = Math.min(0.95, 0.35 + power * 0.6);
      ctx.fillStyle = colors[Math.floor(clamp(hue) * 23)];
      ctx.beginPath();
      ctx.arc(cell.x, cell.y, Math.min(2.25, 0.75 + (power - cell.t) * 2), 0, Math.PI * 2);
      ctx.fill();
    }
  };
  draw(0);
  let start = 0;
  const tick = (now: number) => {
    start ||= now;
    const p = (now - start) / DURATION;
    if (p >= 1) { stop(); return; }
    draw(p);
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return stop;
}

interface Props {
  /** Состояние блока: волна идёт, когда оно сменилось */
  state: string;
  /** Пускать ли волну при таком переходе */
  when: (prev: string, next: string) => boolean;
  tone: WaveTone;
  /** Откуда расходится: доля ширины блока, 0 — левый край */
  from?: number;
  /** Один DOM-элемент; его родитель должен быть position: relative */
  children: ReactElement;
}

type Snapshot = { copy: HTMLElement; height: number } | null;

// Класс, а не хук: копию старого содержимого можно снять только до обновления DOM
export class Wave extends Component<Props> {
  private el: HTMLElement | null = null;
  private stop?: () => void;

  getSnapshotBeforeUpdate(prev: Props): Snapshot {
    const { state, when } = this.props;
    if (!this.el || prev.state === state || !when(prev.state, state)) return null;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
    this.stop?.();
    return { copy: this.el.cloneNode(true) as HTMLElement, height: this.el.offsetHeight };
  }

  componentDidUpdate(_prev: Props, _state: unknown, snap: Snapshot) {
    if (snap && this.el) this.stop = play(this.el, snap.copy, snap.height, this.props.tone, this.props.from ?? 0.1);
  }

  componentWillUnmount() { this.stop?.(); }

  render() {
    return cloneElement(this.props.children, { ref: (el: HTMLElement | null) => { this.el = el; } });
  }
}
