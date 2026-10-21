import type { Chart as ChartJs, ChartConfiguration } from 'chart.js';
import type * as ChartJsModule from 'chart.js';

import { CHART_COLORS, chartData } from './chart-data.ts';
import type { SheetChart } from './chart-data.ts';
import { HEADER_HEIGHT, HEADER_WIDTH } from './constants.ts';
import styles from './Grid.module.css';
import type { GridLayout } from './layout.ts';
import type { SheetModel } from './model.ts';

/** Chart.js, loaded the first time a chart is shown (it isn't part of the main bundle). */
let chartJs: Promise<typeof ChartJsModule> | null = null;
function loadChartJs() {
  chartJs ??= import('chart.js').then((lib) => {
    lib.Chart.register(...lib.registerables);
    return lib;
  });
  return chartJs;
}

export interface ChartCallbacks {
  select(id: number | null): void;
  /** A chart was dragged: its new top-left corner, in unzoomed sheet px. */
  move(id: number, x: number, y: number): void;
  resize(id: number, width: number, height: number): void;
  edit(id: number): void;
  remove(id: number): void;
  /** Shortcuts (Ctrl/Cmd+…) pressed on a chart, which the grid handles (undo, redo, …). */
  shortcut(event: KeyboardEvent): void;
}

interface Item {
  element: HTMLElement;
  canvas: HTMLCanvasElement;
  chart: ChartJs | null;
  /** The chart and sheet version it last drew, to redraw only when they change. */
  drawn: string;
}

/**
 * Charts over the grid: DOM boxes clipped to the cells (not the headers), laid out unzoomed and
 * scaled like the canvas, each drawing with Chart.js. Click selects, dragging moves, the corner
 * handle resizes, double-click edits and Delete removes (through the callbacks, which make the
 * undoable edits).
 */
export class ChartLayer {
  readonly #clip: HTMLElement;
  readonly #content: HTMLElement;
  readonly #callbacks: ChartCallbacks;
  readonly #items = new Map<number, Item>();
  #zoom = 1;

  constructor(container: HTMLElement, callbacks: ChartCallbacks) {
    this.#clip = document.createElement('div');
    this.#clip.className = styles.charts;
    this.#content = document.createElement('div');
    this.#content.className = styles.chartsContent;
    this.#clip.append(this.#content);
    container.append(this.#clip);
    this.#callbacks = callbacks;
  }

  /** Places, adds, removes and redraws the charts. `version` changes whenever the sheet does. */
  update(
    layout: GridLayout,
    model: SheetModel,
    selected: number | null,
    zoom: number,
    version: number,
  ) {
    this.#zoom = zoom;
    Object.assign(this.#clip.style, {
      left: `${HEADER_WIDTH * zoom}px`,
      top: `${HEADER_HEIGHT * zoom}px`,
    });
    this.#content.style.transform = zoom === 1 ? '' : `scale(${zoom})`;
    const charts = model.charts;
    for (const [id, item] of this.#items) {
      if (!charts.some((chart) => chart.id === id)) {
        item.chart?.destroy();
        item.element.remove();
        this.#items.delete(id);
      }
    }
    for (const chart of charts) {
      const item = this.#items.get(chart.id) ?? this.#create(chart.id);
      const x = layout.colX(chart.anchor.col) + chart.anchor.dx - HEADER_WIDTH;
      const y = layout.rowY(chart.anchor.row) + chart.anchor.dy - HEADER_HEIGHT;
      Object.assign(item.element.style, {
        left: `${x}px`,
        top: `${y}px`,
        width: `${chart.width}px`,
        height: `${chart.height}px`,
      });
      item.element.toggleAttribute('data-selected', chart.id === selected);
      item.element.setAttribute('aria-label', `Chart${chart.title ? `: ${chart.title}` : ''}`);
      const drawn = `${version}|${JSON.stringify(chart)}|${zoom}`;
      if (drawn !== item.drawn) {
        item.drawn = drawn;
        void this.#draw(item, chart, model);
      }
    }
  }

  destroy() {
    for (const item of this.#items.values()) item.chart?.destroy();
    this.#items.clear();
    this.#clip.remove();
  }

  #create(id: number): Item {
    const element = document.createElement('div');
    element.className = styles.chart;
    element.tabIndex = 0;
    element.setAttribute('role', 'img');
    const canvas = document.createElement('canvas');
    const handle = document.createElement('div');
    handle.className = styles.chartHandle;
    handle.setAttribute('aria-hidden', 'true');
    element.append(canvas, handle);
    this.#content.append(element);
    const item: Item = { element, canvas, chart: null, drawn: '' };
    this.#items.set(id, item);

    element.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      this.#callbacks.select(id);
      this.#drag(event, element, event.target === handle ? 'resize' : 'move', id);
    });
    element.addEventListener('dblclick', () => this.#callbacks.edit(id));
    element.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey) {
        this.#callbacks.shortcut(event);
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        this.#callbacks.remove(id);
      } else if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault();
        this.#callbacks.select(null);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        this.#callbacks.edit(id);
      }
    });
    return item;
  }

  /** Follows the pointer while a chart moves or resizes; the result is reported on release. */
  #drag(event: PointerEvent, element: HTMLElement, kind: 'move' | 'resize', id: number) {
    event.preventDefault();
    element.setPointerCapture(event.pointerId);
    element.focus();
    const startX = event.clientX;
    const startY = event.clientY;
    const left = element.offsetLeft;
    const top = element.offsetTop;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    let moved = false;
    const onMove = (move: PointerEvent) => {
      const dx = (move.clientX - startX) / this.#zoom;
      const dy = (move.clientY - startY) / this.#zoom;
      moved ||= Math.abs(dx) + Math.abs(dy) > 2;
      if (kind === 'move') {
        element.style.left = `${left + dx}px`;
        element.style.top = `${top + dy}px`;
      } else {
        element.style.width = `${Math.max(160, width + dx)}px`;
        element.style.height = `${Math.max(100, height + dy)}px`;
      }
    };
    const onUp = () => {
      element.removeEventListener('pointermove', onMove);
      element.removeEventListener('pointerup', onUp);
      element.removeEventListener('pointercancel', onUp);
      if (!moved) return;
      if (kind === 'move') {
        this.#callbacks.move(
          id,
          element.offsetLeft + HEADER_WIDTH,
          element.offsetTop + HEADER_HEIGHT,
        );
      } else this.#callbacks.resize(id, element.offsetWidth, element.offsetHeight);
    };
    element.addEventListener('pointermove', onMove);
    element.addEventListener('pointerup', onUp);
    element.addEventListener('pointercancel', onUp);
  }

  async #draw(item: Item, chart: SheetChart, model: SheetModel) {
    const { Chart } = await loadChartJs();
    if (!this.#items.has(chart.id)) return;
    const config = chartConfig(chart, model, (window.devicePixelRatio || 1) * this.#zoom);
    item.chart?.destroy();
    item.chart = new Chart(item.canvas, config);
  }
}

/** Chart.js settings for a chart: its type, data and title, without animation. */
function chartConfig(
  chart: SheetChart,
  model: SheetModel,
  devicePixelRatio: number,
): ChartConfiguration {
  const { labels, series } = chartData(model, chart);
  const common = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false as const,
    devicePixelRatio,
    plugins: {
      title: { display: chart.title !== '', text: chart.title },
      legend: { display: chart.type === 'pie' || series.length > 1 },
    },
  };
  if (chart.type === 'pie') {
    return {
      type: 'pie',
      data: {
        labels,
        datasets: [
          {
            label: series[0]?.name ?? '',
            data: series[0]?.values ?? [],
            backgroundColor: labels.map((_, i) => CHART_COLORS[i % CHART_COLORS.length]),
          },
        ],
      },
      options: common,
    };
  }
  if (chart.type === 'scatter') {
    return {
      type: 'scatter',
      data: {
        datasets: series.map((s, i) => ({
          label: s.name,
          data: s.values.map((y, j) => ({ x: Number(labels[j]), y: y ?? NaN })),
          backgroundColor: CHART_COLORS[i % CHART_COLORS.length],
        })),
      },
      options: common,
    };
  }
  const line = chart.type === 'line' || chart.type === 'area';
  return {
    type: line ? 'line' : 'bar',
    data: {
      labels,
      datasets: series.map((s, i) => {
        const color = CHART_COLORS[i % CHART_COLORS.length];
        return {
          label: s.name,
          data: s.values,
          backgroundColor: chart.type === 'area' ? `${color}55` : color,
          borderColor: color,
          fill: chart.type === 'area',
        };
      }),
    },
    options: { ...common, indexAxis: chart.type === 'bar' ? 'y' : 'x' },
  };
}
