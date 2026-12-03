import { NgZone } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Chart } from 'chart.js';
import type { LineAnnotationOptions } from 'chartjs-plugin-annotation';

import { ChartCanvasComponent } from './chart-canvas.component';

describe('ChartCanvasComponent', () => {
  let fixture: ComponentFixture<ChartCanvasComponent>;
  let component: ChartCanvasComponent;

  let originalMatchMedia: typeof window.matchMedia;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [ChartCanvasComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(ChartCanvasComponent);
    component = fixture.componentInstance;

    // Headless Chrome (as run in CI/this test suite) reports
    // prefers-reduced-motion as matching by default, unlike a real browser
    // with no OS preference set - pin it to "no preference" here so every
    // test gets the deliberate, deterministic animation duration unless it
    // explicitly opts into the reduced-motion path below.
    originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: false, media: query }) as MediaQueryList) as typeof window.matchMedia;
  });

  afterEach(() => {
    fixture.destroy();
    window.matchMedia = originalMatchMedia;
  });

  it('maps result_records into bar values (parsing money-formatted strings) and a % acumulado line', () => {
    component.records = [
      { Vendedor: 'Ana', Neto: '$ 1.200', '% acumulado': 60 },
      { Vendedor: 'Luis', Neto: 800, '% acumulado': 100 },
    ];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';

    fixture.detectChanges();

    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    const chart = Chart.getChart(canvas);

    expect(chart).toBeTruthy();
    expect(chart!.data.labels).toEqual(['Ana', 'Luis']);
    expect(chart!.data.datasets[0].data).toEqual([1200, 800]);
    expect(chart!.data.datasets[1].data).toEqual([60, 100]);
  });

  for (const [view, stacked] of [
    ['agrupadas', false],
    ['apiladas', true],
  ] as const) {
    it(`draws the cross table as ${view} bars: one dataset per column (stacked: ${stacked})`, () => {
      component.records = [
        { Vendedor: 'Ana', Norte: '$ 300', 'Otros (2)': '$ 100' },
        { Vendedor: 'Luis', Norte: 0, 'Otros (2)': '$ 200' },
      ];
      component.categoryKey = 'Vendedor';
      component.valueKey = 'Saldo';
      component.seriesKeys = ['Norte', 'Otros (2)'];
      component.view = view;

      fixture.detectChanges();

      const chart = Chart.getChart(fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement)!;
      expect(chart.data.labels).toEqual(['Ana', 'Luis']);
      expect(chart.data.datasets.length).toBe(2);
      expect(chart.data.datasets.map((d) => d.label)).toEqual(['Norte', 'Otros (2)']);
      expect(chart.data.datasets[0].data).toEqual([300, 0]);
      expect(chart.data.datasets[1].data).toEqual([100, 200]);
      const scales = chart.options.scales as Record<string, { stacked?: boolean }>;
      expect(scales['x'].stacked).toBe(stacked);
      expect(scales['y'].stacked).toBe(stacked);
      expect(component.chartAriaLabel).toContain(view);
    });
  }

  it('its label says the backend 80% count and group total when given (folded "Otros"), else counts the rows', () => {
    component.records = [
      { Cliente: 'C0', Saldo: '$ 900', '% acumulado': '45,0 %' },
      { Cliente: 'Otros (88)', Saldo: '$ 1.100', '% acumulado': '100,0 %' },
    ];
    component.categoryKey = 'Cliente';
    component.valueKey = 'Saldo';
    expect(component.chartAriaLabel).toContain('2 categorías; 2 concentran el 80%');
    component.vitalCount = 23;
    component.groupCount = 90;
    expect(component.chartAriaLabel).toContain('90 categorías; 23 concentran el 80%');
  });

  it('produces NaN (a chart gap), not a misleading 0, for an unparseable value', () => {
    component.records = [{ Vendedor: 'Ana', Neto: 'n/a', '% acumulado': 100 }];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';

    fixture.detectChanges();

    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    const chart = Chart.getChart(canvas);

    expect(chart!.data.datasets[0].data[0]).toBeNaN();
  });

  it('formats the tooltip label: money prefix for money columns, decimals kept for others, % for the line, and a placeholder for missing data', () => {
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';

    const barContext = { dataset: { type: 'bar', label: 'Neto' }, parsed: { y: 1200 } } as any;
    expect((component as any).formatTooltipLabel(barContext)).toBe('Neto: $ 1.200');

    component.valueKey = 'Promedio';
    const nonMoneyContext = { dataset: { type: 'bar', label: 'Promedio' }, parsed: { y: 1234.56 } } as any;
    expect((component as any).formatTooltipLabel(nonMoneyContext)).toBe('Promedio: 1.234,56');

    const lineContext = { dataset: { type: 'line', label: '% acumulado' }, parsed: { y: 82.5 } } as any;
    expect((component as any).formatTooltipLabel(lineContext)).toBe('% acumulado: 82,5%');

    const missingContext = { dataset: { type: 'bar', label: 'Promedio' }, parsed: { y: null } } as any;
    expect((component as any).formatTooltipLabel(missingContext)).toBe('Promedio: sin dato');
  });

  it('animates in under 1 second (explicit duration, not relying on Chart.js default)', () => {
    component.records = [{ Vendedor: 'Ana', Neto: 100, '% acumulado': 100 }];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';

    fixture.detectChanges();

    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    const chart = Chart.getChart(canvas);
    const animation = chart!.options.animation as { duration?: number; easing?: string };
    // Exact values, not just "under 1000" - a regression that widened this
    // to e.g. 950ms would still pass a bounds-only check while defeating
    // the story's intent of a snappy, deliberately-chosen duration.
    expect(animation?.duration).toBe(700);
    expect(animation?.easing).toBe('easeOutQuart');
  });

  it('reuses the same Chart instance on data changes instead of creating a duplicate', () => {
    component.records = [{ Vendedor: 'Ana', Neto: 100, '% acumulado': 100 }];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';
    fixture.detectChanges();

    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    const firstChart = Chart.getChart(canvas);

    component.records = [
      { Vendedor: 'Ana', Neto: 100, '% acumulado': 50 },
      { Vendedor: 'Luis', Neto: 200, '% acumulado': 100 },
    ];
    component.ngOnChanges({});
    fixture.detectChanges();

    const secondChart = Chart.getChart(canvas);
    expect(secondChart).toBe(firstChart);
    expect(secondChart!.data.labels).toEqual(['Ana', 'Luis']);
    // The story's own claim (Implementation Notes) is that the animation
    // config applies "tanto a la creación inicial como a cada
    // regeneración" - assert that here instead of only in the
    // creation-only test above.
    expect((secondChart!.options.animation as { duration?: number })?.duration).toBe(700);
  });

  it('disables animation when the OS/browser requests reduced motion', () => {
    window.matchMedia = ((query: string) => ({ matches: true, media: query }) as MediaQueryList) as typeof window.matchMedia;

    component.records = [{ Vendedor: 'Ana', Neto: 100, '% acumulado': 100 }];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';
    fixture.detectChanges();

    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    const chart = Chart.getChart(canvas);
    expect((chart!.options.animation as { duration?: number })?.duration).toBe(0);
  });

  function getLine80Annotation(canvas: HTMLCanvasElement): LineAnnotationOptions {
    const chart = Chart.getChart(canvas);
    const annotations = (chart!.options.plugins as { annotation?: { annotations?: Record<string, unknown> } })
      ?.annotation?.annotations;
    return annotations?.['line80'] as LineAnnotationOptions;
  }

  it('draws an 80% reference line annotation on the cumulative axis, with a visible label', () => {
    component.records = [{ Vendedor: 'Ana', Neto: 100, '% acumulado': 100 }];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';

    fixture.detectChanges();

    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    const line80 = getLine80Annotation(canvas);

    expect(line80).toBeTruthy();
    expect(line80.yMin).toBe(80);
    expect(line80.yMax).toBe(80);
    expect(line80.yScaleID).toBe('y1');
    expect(line80.label?.display).toBe(true);
    expect(line80.label?.content).toBe('80%');
  });

  it('keeps the 80% annotation after regenerating with different data (update path, not just creation)', () => {
    component.records = [{ Vendedor: 'Ana', Neto: 100, '% acumulado': 100 }];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';
    fixture.detectChanges();

    component.records = [
      { Vendedor: 'Ana', Neto: 100, '% acumulado': 50 },
      { Vendedor: 'Luis', Neto: 200, '% acumulado': 100 },
    ];
    component.ngOnChanges({});
    fixture.detectChanges();

    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    const line80 = getLine80Annotation(canvas);
    expect(line80?.yMin).toBe(80);
  });

  it('reads bar/line/reference-line colors from the app design tokens, not hardcoded hex', () => {
    document.documentElement.style.setProperty('--chart-main', 'rgb(1, 2, 3)');
    document.documentElement.style.setProperty('--chart-line', 'rgb(4, 5, 6)');
    document.documentElement.style.setProperty('--ink-muted', 'rgb(7, 8, 9)');

    try {
      component.records = [{ Vendedor: 'Ana', Neto: 100, '% acumulado': 100 }];
      component.categoryKey = 'Vendedor';
      component.valueKey = 'Neto';
      fixture.detectChanges();

      const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
      const chart = Chart.getChart(canvas);

      expect((chart!.data.datasets[0].backgroundColor as string[])[0]).toBe('rgb(1, 2, 3)');
      expect(chart!.data.datasets[1].borderColor).toBe('rgb(4, 5, 6)');
      const line80 = getLine80Annotation(canvas);
      expect(line80.borderColor).toBe('rgb(7, 8, 9)');
      // Both borderColor and label.backgroundColor come from the same
      // `colors.referenceLine` value - assert both so a future change that
      // decoupled them (e.g. an accidental hardcoded label color) would
      // fail here.
      expect(line80.label?.backgroundColor).toBe('rgb(7, 8, 9)');
    } finally {
      document.documentElement.style.removeProperty('--chart-main');
      document.documentElement.style.removeProperty('--chart-line');
      document.documentElement.style.removeProperty('--ink-muted');
    }
  });

  it('falls back to the hardcoded color when a design token resolves empty', () => {
    // getComputedStyle on a real element never returns undefined for an
    // unset custom property, just an empty string - this is the actual
    // fallback trigger designToken()'s own doc comment describes, not the
    // unreachable-in-a-browser `typeof document === 'undefined'` branch.
    document.documentElement.style.setProperty('--chart-main', '');

    component.records = [{ Vendedor: 'Ana', Neto: 100, '% acumulado': 100 }];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';
    fixture.detectChanges();

    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    const chart = Chart.getChart(canvas);
    expect((chart!.data.datasets[0].backgroundColor as string[])[0]).toBe('#0f7f8c');
  });

  it('creates and updates the Chart.js instance outside Angular\'s zone', () => {
    // Root-cause regression test for a real hang found via live testing with
    // production Excel files: Chart.js's `responsive: true` attaches a
    // ResizeObserver, and its animation loop uses requestAnimationFrame -
    // zone.js patches both, so every resize/animation tick re-entered
    // Angular's zone and ran a full change-detection cycle. Inside the
    // dashboard's CSS Grid (auto-fit columns, percentage-width canvases),
    // that let a sub-pixel layout change from one chart's own resize
    // trigger ANOTHER zone-triggered CD cycle, feeding back into another
    // resize - a self-sustaining loop that pegged a CPU core indefinitely.
    // Confirmed via a standalone Chart.js reproduction (same options/data,
    // no Angular) that rendered instantly with no hang - zone.js was the
    // missing variable. This test fails if a future edit moves Chart.js
    // creation/update back inside the Angular zone.
    const ngZone = TestBed.inject(NgZone);
    const runOutsideSpy = spyOn(ngZone, 'runOutsideAngular').and.callThrough();

    component.records = [{ Vendedor: 'Ana', Neto: 100, '% acumulado': 100 }];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';
    fixture.detectChanges();

    // Exact call count is an Angular/TestBed lifecycle-invocation detail
    // (ngAfterViewInit + this harness's un-bound property assignment both
    // end up triggering a render() pass here) - what this test protects is
    // the invariant that matters: every render() pass goes through
    // runOutsideAngular, and a second, independent update triggers it
    // again (not just once ever, e.g. from a stale reference).
    const callsAfterFirstRender = runOutsideSpy.calls.count();
    expect(callsAfterFirstRender).toBeGreaterThan(0);

    component.records = [
      { Vendedor: 'Ana', Neto: 100, '% acumulado': 50 },
      { Vendedor: 'Luis', Neto: 200, '% acumulado': 100 },
    ];
    component.ngOnChanges({});
    fixture.detectChanges();

    expect(runOutsideSpy.calls.count()).toBeGreaterThan(callsAfterFirstRender);
  });

  it('sets an aria-label on the canvas summarizing the chart', () => {
    component.records = [{ Vendedor: 'Ana', Neto: 100, '% acumulado': 100 }];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';

    fixture.detectChanges();

    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    expect(canvas.getAttribute('aria-label')).toContain('Neto');
    expect(canvas.getAttribute('aria-label')).toContain('Vendedor');
  });

  it('colors the 80% "vital few" bars with the data color and the rest muted', () => {
    component.records = [
      { Vendedor: 'Ana', Neto: 70, '% acumulado': 70 },
      { Vendedor: 'Luis', Neto: 20, '% acumulado': 90 },
      { Vendedor: 'Eva', Neto: 10, '% acumulado': 100 },
    ];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';
    fixture.detectChanges();

    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    const colors = Chart.getChart(canvas)!.data.datasets[0].backgroundColor as string[];
    // Ana (70%) and Luis (crosses 80% at 90%) are vital; Eva is the rest.
    expect(colors[0]).toBe(colors[1]);
    expect(colors[2]).not.toBe(colors[0]);
  });

  it('limits bars to topN and switches to a horizontal ranking or a donut with "Otros"', () => {
    component.records = Array.from({ length: 8 }, (_v, i) => ({ Vendedor: `V${i}`, Neto: 100 - i * 10 }));
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';
    component.topN = 5;
    fixture.detectChanges();
    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    expect(Chart.getChart(canvas)!.data.labels!.length).toBe(5);

    component.view = 'ranking';
    component.ngOnChanges({});
    const ranking = Chart.getChart(canvas)!;
    expect((ranking.options as { indexAxis?: string }).indexAxis).toBe('y');

    component.view = 'dona';
    component.ngOnChanges({});
    const donut = Chart.getChart(canvas)!;
    expect((donut.config as { type?: string }).type).toBe('doughnut');
    expect(donut.data.labels).toEqual(['V0', 'V1', 'V2', 'V3', 'V4', 'Otros (3)']);
  });

  it('derives % acumulado from the values when the records lack it', () => {
    component.records = [
      { Vendedor: 'Ana', Neto: 75 },
      { Vendedor: 'Luis', Neto: 25 },
    ];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';
    fixture.detectChanges();
    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    expect(Chart.getChart(canvas)!.data.datasets[1].data).toEqual([75, 100]);
  });

  it("a click picks its category; the donut's own 'Otros' carries the slices it leaves out", () => {
    component.records = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((v, i) => ({ Vendedor: v, Neto: 100 - i }));
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Neto';
    component.view = 'dona';
    fixture.detectChanges();
    const picks: unknown[] = [];
    component.barClick.subscribe((p) => picks.push(p));
    const click = (index: number) =>
      (component as unknown as { onChartClick: (e: unknown, els: unknown[]) => void }).onChartClick({}, [
        { index, datasetIndex: 0 },
      ]);
    click(1);
    click(5);
    expect(picks).toEqual([
      { label: 'B', series: null },
      { label: 'Otros (2)', series: null, shownLabels: ['A', 'B', 'C', 'D', 'E'] },
    ]);
    // A click outside any bar picks nothing.
    (component as unknown as { onChartClick: (e: unknown, els: unknown[]) => void }).onChartClick({}, []);
    expect(picks.length).toBe(2);
  });

  it('grouped bars pick the bar under the pointer: its row and its series (column)', () => {
    component.records = [
      { Vendedor: 'Ana', Norte: 300, Sur: 100 },
      { Vendedor: 'Luis', Norte: 50, Sur: 200 },
    ];
    component.categoryKey = 'Vendedor';
    component.valueKey = 'Saldo';
    component.seriesKeys = ['Norte', 'Sur'];
    component.view = 'agrupadas';
    fixture.detectChanges();
    const chart = Chart.getChart(fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement)!;
    spyOn(chart, 'getElementsAtEventForMode').and.returnValue([{ index: 1, datasetIndex: 1 } as never]);
    const picks: unknown[] = [];
    component.barClick.subscribe((p) => picks.push(p));
    (component as unknown as { onChartClick: (e: unknown, els: unknown[]) => void }).onChartClick(
      { native: new MouseEvent('click') },
      [{ index: 0, datasetIndex: 0 }],
    );
    expect(picks).toEqual([{ label: 'Luis', series: 'Sur' }]);
  });
});
