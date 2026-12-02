import { Component, EventEmitter, Input, OnChanges, Output } from '@angular/core';

import { AnalysisBlock, AnalysisSummary, ColumnFilter } from '../../models/api.models';
import { BLOCK_VIEWS, BlockView, FilterRequest } from '../analysis-block/analysis-block.component';
import { formatCuadreValue, rowsText } from '../cuadre/cuadre-line.component';
import { DetailRequest } from '../detail-rows/group-filters';
import { buildParetoRows, formatValue } from '../pareto-data';

interface MetricGroup {
  metrica: string;
  bloques: AnalysisBlock[];
  total: number | null;
}

const VIEW_STORAGE_KEY = 'sico.dashboard.view';
const ALL = '__todas__';

function readStoredView(): BlockView {
  try {
    const stored = localStorage.getItem(VIEW_STORAGE_KEY);
    if (BLOCK_VIEWS.some((v) => v.value === stored)) {
      return stored as BlockView;
    }
  } catch {
    // Storage blocked (private window, policy) - default below.
  }
  return 'pareto';
}

/**
 * The catálogo automático's output as an explorable dashboard: a summary of
 * what was analyzed (and what was left out, and why), one tab per métrica
 * so a wide file doesn't become an endless scroll, and a dashboard-wide
 * "ver como" control that switches every card's view at once. Each card
 * (app-analysis-block) stays independently explorable. Groups keep the
 * backend's own order (money-looking metrics first, analysis_catalog.py's
 * _prioritized_metrics) - never re-sorted here.
 */
@Component({
  selector: 'app-analysis-dashboard',
  standalone: false,
  templateUrl: './analysis-dashboard.component.html',
  styleUrl: './analysis-dashboard.component.scss',
})
export class AnalysisDashboardComponent implements OnChanges {
  @Input() bloques: AnalysisBlock[] = [];
  @Input() resumen: AnalysisSummary | null = null;
  // True while a filtered/unfiltered regeneration is running (chip disabled).
  @Input() busy = false;
  // Cross-filter: the parent re-runs the whole catalog with these filters.
  @Output() filtersChange = new EventEmitter<ColumnFilter[]>();
  // "Ver las filas" of a card's category (over this dashboard's filters).
  @Output() detailRequested = new EventEmitter<DetailRequest>();

  readonly views = BLOCK_VIEWS;
  readonly ALL = ALL;
  readonly formatValue = formatValue;

  groups: MetricGroup[] = [];
  activeMetric: string = ALL;
  globalView: BlockView = readStoredView();

  ngOnChanges(): void {
    const byMetric = new Map<string, AnalysisBlock[]>();
    for (const bloque of this.bloques) {
      const list = byMetric.get(bloque.metrica);
      if (list) {
        list.push(bloque);
      } else {
        byMetric.set(bloque.metrica, [bloque]);
      }
    }
    this.groups = Array.from(byMetric.entries()).map(([metrica, bloques]) => ({
      metrica,
      bloques,
      total: this.metricTotal(metrica, bloques),
    }));
    // A single métrica needs no tabs; several start on the first (the
    // headline money metric) instead of every chart at once.
    if (!this.groups.some((g) => g.metrica === this.activeMetric)) {
      this.activeMetric = this.groups.length > 1 ? this.groups[0].metrica : ALL;
    }
  }

  // The net total of the filtered rows, computed by the backend: a card's
  // own total leaves out the groups outside its ranking (blank, net <= 0),
  // so it can't stand for the whole métrica. Only a métrica that is added
  // up has one; an older backend without `totales` falls back to a card.
  private metricTotal(metrica: string, bloques: AnalysisBlock[]): number | null {
    // Cuadre (13-2): the same figure rounded once by the backend.
    const line = this.resumen?.cuadre?.metricas?.find((m) => m.metrica === metrica);
    if (line && line.filtrado !== null && Number.isFinite(line.filtrado)) {
      return line.filtrado;
    }
    const totales = this.resumen?.totales;
    if (totales) {
      const value = totales[metrica];
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }
    for (const b of bloques) {
      if (b.resultado.error) {
        continue;
      }
      const rows = buildParetoRows(b.resultado.result_records, b.dimension, b.metrica);
      if (rows.length) {
        return rows.reduce((sum, r) => (Number.isFinite(r.value) ? sum + r.value : sum), 0);
      }
    }
    return null;
  }

  // Cuadre al peso of the summary (13-2), one line per summed métrica:
  // "Total del archivo $ X · 519 filas = con los filtros $ Y · 386 filas +
  // quitado por los filtros $ Z · 133 filas" - every figure rounded once by
  // the backend; nothing is added up here.
  get cuadreLines(): string[] {
    const cuadre = this.resumen?.cuadre;
    if (!cuadre) {
      return [];
    }
    const piece = (label: string, value: number | null, rows: number, dinero: boolean, decimales: number) =>
      value === null || !Number.isFinite(value)
        ? `${label} · ${rowsText(rows)}`
        : `${label} ${formatCuadreValue(value, dinero, decimales)} · ${rowsText(rows)}`;
    const metricas = cuadre.metricas?.length ? cuadre.metricas : [null];
    return metricas.map((m) => {
      const dinero = m?.dinero ?? false;
      const decimales = m?.decimales ?? 0;
      const name = m ? `Total del archivo (${m.metrica})` : 'Total del archivo';
      const whole = piece(name, m?.archivo ?? null, cuadre.filasArchivo, dinero, decimales);
      if (!cuadre.conFiltros) {
        return whole;
      }
      return (
        `${whole} = ${piece('con los filtros', m?.filtrado ?? null, cuadre.filas, dinero, decimales)} + ` +
        piece('quitado por los filtros', m?.quitado ?? null, cuadre.filasQuitadas, dinero, decimales)
      );
    });
  }

  get visibleGroups(): MetricGroup[] {
    return this.activeMetric === ALL ? this.groups : this.groups.filter((g) => g.metrica === this.activeMetric);
  }

  get omitidas() {
    return this.resumen?.omitidas ?? [];
  }

  get activeFilters(): ColumnFilter[] {
    return this.resumen?.filtros ?? [];
  }

  get filtered(): boolean {
    return this.activeFilters.length > 0;
  }

  get repetidas() {
    return this.resumen?.repetidas ?? [];
  }

  get textoLibre() {
    return this.resumen?.textoLibre ?? [];
  }

  onFilterRequested(req: FilterRequest): void {
    const others = this.activeFilters.filter((f) => f.column !== req.column);
    this.filtersChange.emit([...others, { column: req.column, values: [req.value] }]);
  }

  removeFilter(column: string): void {
    this.filtersChange.emit(this.activeFilters.filter((f) => f.column !== column));
  }

  get demasiadas() {
    return this.omitidas.filter((o) => o.valores >= 2);
  }

  get unValor() {
    return this.omitidas.filter((o) => o.valores < 2);
  }

  setMetric(metrica: string): void {
    this.activeMetric = metrica;
  }

  onTabKeydown(event: KeyboardEvent, index: number): void {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) {
      return;
    }
    event.preventDefault();
    const ids = [ALL, ...this.groups.map((g) => g.metrica)];
    const next = (index + step + ids.length) % ids.length;
    this.activeMetric = ids[next];
    const list = (event.currentTarget as HTMLElement).parentElement;
    queueMicrotask(() => (list?.children[next] as HTMLElement | undefined)?.focus());
  }

  setGlobalView(view: BlockView): void {
    this.globalView = view;
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, view);
    } catch {
      // Preference just won't persist.
    }
  }
}
