import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { environment } from '../../../environments/environment';
import {
  Aggregation,
  ApiResponse,
  AutoAnalysisResult,
  BuilderRequest,
  CellResult,
  ChartResult,
  ClassifyColumnsResult,
  ColumnClassification,
  ColumnFilter,
  ColumnRange,
  ColumnValuesResult,
  CompareRequest,
  CompareResult,
  ExplainChangeRequest,
  ExplainChangeResult,
  ComparisonFileResult,
  ComputedApplyResult,
  ComputedColumnDef,
  ComputedPreviewResult,
  DetailRowsResult,
  ExcelExportRequest,
  FilteredCount,
  HealthResult,
  ManualFilter,
  LoadResult,
  ParetoNarrativeResponse,
  ParetoStats,
  TablesPayload,
  TableResult,
} from '../../models/api.models';
import { getMoneyColumns } from '../../shared/money-format';

// The explicit "Es dinero" list (step 2 of Sin código) travels with every
// request that formats numbers; absent until the user has a classification,
// and then the backend keeps its name heuristic.
function moneyColumns(): { moneyColumns?: string[] } {
  const list = getMoneyColumns();
  return list ? { moneyColumns: list } : {};
}

@Injectable({ providedIn: 'root' })
export class NotebookService {
  private readonly base = environment.apiUrl;

  constructor(private http: HttpClient) {}

  execute(code: string): Observable<ApiResponse<CellResult>> {
    return this.http.post<ApiResponse<CellResult>>(`${this.base}/api/notebook/execute`, { code });
  }

  restart(): Observable<ApiResponse<unknown>> {
    return this.http.post<ApiResponse<unknown>>(`${this.base}/api/notebook/restart`, {});
  }

  uploadExcel(file: File, variable: string): Observable<ApiResponse<LoadResult>> {
    const form = new FormData();
    form.append('file', file);
    form.append('variable', variable);
    return this.http.post<ApiResponse<LoadResult>>(`${this.base}/api/notebook/upload-excel`, form);
  }

  confirmExcelCleanup(excludeColumns: string[] = []): Observable<ApiResponse<LoadResult>> {
    return this.http.post<ApiResponse<LoadResult>>(`${this.base}/api/notebook/confirm-excel-cleanup`, {
      excludeColumns,
    });
  }

  // Multi-sheet workbook: stack the chosen sheets into one df (column "Hoja").
  selectSheets(sheets: string[]): Observable<ApiResponse<LoadResult>> {
    return this.http.post<ApiResponse<LoadResult>>(`${this.base}/api/notebook/select-sheets`, { sheets });
  }

  health(): Observable<ApiResponse<HealthResult>> {
    return this.http.get<ApiResponse<HealthResult>>(`${this.base}/api/health`);
  }

  cancelExcelCleanup(): Observable<ApiResponse<unknown>> {
    return this.http.post<ApiResponse<unknown>>(`${this.base}/api/notebook/cancel-excel-cleanup`, {});
  }

  generateChart(
    variable: string,
    columns: string[],
    valueColumn: string | null,
    chartType: string,
    force = false,
    filters: ManualFilter[] = [],
  ): Observable<ApiResponse<ChartResult>> {
    return this.http.post<ApiResponse<ChartResult>>(`${this.base}/api/notebook/generate-chart`, {
      variable,
      columns,
      valueColumn,
      chartType,
      force,
      filters,
      ...moneyColumns(),
    });
  }

  sortTable(
    variable: string,
    valueColumn: string,
    ascending: boolean,
    filters: ManualFilter[] = [],
  ): Observable<ApiResponse<TableResult>> {
    return this.http.post<ApiResponse<TableResult>>(`${this.base}/api/notebook/sort-table`, {
      variable,
      valueColumn,
      ascending,
      filters,
      ...moneyColumns(),
    });
  }

  summaryTable(
    variable: string,
    columns: string[],
    valueColumn: string | null,
    detail = false,
    filters: ManualFilter[] = [],
    agg: Aggregation = 'sum',
    options: { topN?: number | null; showPercent?: boolean; restRow?: boolean } = {},
  ): Observable<ApiResponse<TableResult>> {
    return this.http.post<ApiResponse<TableResult>>(`${this.base}/api/notebook/summary-table`, {
      variable,
      columns,
      valueColumn,
      detail,
      filters,
      agg,
      ...options,
      ...moneyColumns(),
    });
  }

  // Manual builder (paso 4): "Filas por" x "Columnas por" cross table with
  // totals (also rows by month when "Filas por" is a date).
  pivotTable(request: BuilderRequest): Observable<ApiResponse<TableResult>> {
    return this.http.post<ApiResponse<TableResult>>(`${this.base}/api/notebook/pivot-table`, {
      ...request,
      ...moneyColumns(),
    });
  }

  // Story 8.4: distinct values of a column, for the "Filtrar por columna"
  // checkbox list (Excel-style: "choose which values to include").
  // `search` narrows a column with more than 500 distinct values on the
  // server; totalValues/truncated say how many there are in all.
  columnValues(variable: string, column: string, search?: string): Observable<ApiResponse<ColumnValuesResult>> {
    return this.http.post<ApiResponse<ColumnValuesResult>>(`${this.base}/api/notebook/column-values`, {
      variable,
      column,
      ...(search ? { search } : {}),
    });
  }

  // "X de N filas" counter of the Análisis a mano filters.
  filteredCount(variable: string, filters: ManualFilter[]): Observable<ApiResponse<FilteredCount>> {
    return this.http.post<ApiResponse<FilteredCount>>(`${this.base}/api/notebook/filtered-count`, {
      variable,
      filters,
    });
  }

  // "Ver las filas" of a figure: the filters plus its group filters; the
  // sum of `valueColumn` and the first 100 rows.
  /** Vista previa (10 filas) de `columns[index]` sin cambiar nada en la sesión. */
  previewComputedColumn(
    variable: string,
    columns: ComputedColumnDef[],
    index: number,
    today: string,
  ): Observable<ApiResponse<ComputedPreviewResult>> {
    return this.http.post<ApiResponse<ComputedPreviewResult>>(`${this.base}/api/notebook/computed-columns/preview`, {
      variable,
      columns,
      index,
      today,
    });
  }

  /** Deja en la sesión exactamente estas calculadas (lista completa, todo o nada). */
  applyComputedColumns(
    variable: string,
    columns: ComputedColumnDef[],
    today: string,
  ): Observable<ApiResponse<ComputedApplyResult>> {
    return this.http.post<ApiResponse<ComputedApplyResult>>(`${this.base}/api/notebook/computed-columns`, {
      variable,
      columns,
      today,
    });
  }

  detailRows(
    variable: string,
    filters: ManualFilter[],
    valueColumn: string | null,
  ): Observable<ApiResponse<DetailRowsResult>> {
    return this.http.post<ApiResponse<DetailRowsResult>>(`${this.base}/api/notebook/detail-rows`, {
      variable,
      filters,
      ...(valueColumn ? { valueColumn } : {}),
    });
  }

  // Min/max hints for a numeric or date range filter.
  columnRange(variable: string, column: string, kind: 'numero' | 'fecha'): Observable<ApiResponse<ColumnRange>> {
    return this.http.post<ApiResponse<ColumnRange>>(`${this.base}/api/notebook/column-range`, {
      variable,
      column,
      kind,
    });
  }

  // «Comparar cortes»: the second file (its columns matched by name to the
  // main file's). Never replaces the main file.
  uploadComparison(file: File): Observable<ApiResponse<ComparisonFileResult>> {
    const form = new FormData();
    form.append('file', file);
    return this.http.post<ApiResponse<ComparisonFileResult>>(`${this.base}/api/notebook/comparison-file`, form);
  }

  // The two cuts side by side (filters apply to both).
  compareCuts(request: CompareRequest): Observable<ApiResponse<CompareResult>> {
    return this.http.post<ApiResponse<CompareResult>>(`${this.base}/api/notebook/compare-cuts`, {
      ...request,
      ...moneyColumns(),
    });
  }

  // «Explicar este cambio»: where the comparison's figure moved, per column.
  explainChange(request: ExplainChangeRequest): Observable<ApiResponse<ExplainChangeResult>> {
    return this.http.post<ApiResponse<ExplainChangeResult>>(`${this.base}/api/notebook/explain-change`, {
      ...request,
      ...moneyColumns(),
    });
  }

  // .xlsx of the comparison (every group). An error comes back inside the Blob.
  exportComparison(request: CompareRequest): Observable<Blob> {
    return this.http.post(
      `${this.base}/api/notebook/export-comparison`,
      { ...request, ...moneyColumns() },
      { responseType: 'blob' },
    );
  }

  // Native .xlsx of what step 4 shows (filters applied, the uploaded file's
  // format). An error comes back as a JSON ApiResponse inside the Blob.
  exportExcel(request: ExcelExportRequest): Observable<Blob> {
    return this.http.post(
      `${this.base}/api/notebook/export-excel`,
      { ...request, ...moneyColumns() },
      { responseType: 'blob' },
    );
  }

  // User feedback (replaces the removed deterministic/hardcoded comparison
  // text): sends the crossing stats AND the full row/group record lists
  // (user's explicit "Todo (los 88 grupos y las 171 filas completos)" after
  // asking why only a top-1 summary was sent) to the real assistant, once
  // both "Ordenar tabla" and "Resumen y porcentaje por columna" exist - see
  // pareto_narrative.py's security notes.
  paretoNarrative(
    valueColumnRow: string,
    rowStats: ParetoStats,
    rowRecords: Record<string, unknown>[],
    groupColumnsLabel: string,
    valueColumnGroup: string,
    groupStats: ParetoStats,
    groupRecords: Record<string, unknown>[],
  ): Observable<ApiResponse<ParetoNarrativeResponse>> {
    return this.http.post<ApiResponse<ParetoNarrativeResponse>>(`${this.base}/api/notebook/pareto-narrative`, {
      valueColumnRow,
      rowStats,
      rowRecords,
      groupColumnsLabel,
      valueColumnGroup,
      groupStats,
      groupRecords,
      // Only ever called after the user confirmed the consent dialog that
      // lists what is sent (no-code-table); the backend rejects without it.
      consent: true,
    });
  }

  // Capa semántica: suggests a role for every column of whatever Excel this
  // session already bound - no payload needed, the backend already knows
  // which DataFrame/profile belongs to this session (WorkerManager.
  // get_known_profile, same lookup the guided module uses).
  classifyColumns(): Observable<ApiResponse<ClassifyColumnsResult>> {
    return this.http.post<ApiResponse<ClassifyColumnsResult>>(`${this.base}/api/notebook/classify-columns`, {});
  }

  // Catálogo automático: runs a Pareto per dimension x metrica combination
  // the CONFIRMED (possibly user-corrected) classification enables - pure
  // pandas, no AI in this call.
  autoAnalysis(
    classifications: ColumnClassification[],
    aggregations: Record<string, Aggregation> = {},
    filters: ColumnFilter[] = [],
  ): Observable<ApiResponse<AutoAnalysisResult>> {
    return this.http.post<ApiResponse<AutoAnalysisResult>>(`${this.base}/api/notebook/auto-analysis`, {
      classifications,
      aggregations,
      filters,
      ...moneyColumns(),
    });
  }

  listTables(): Observable<ApiResponse<TablesPayload>> {
    return this.http.get<ApiResponse<TablesPayload>>(`${this.base}/api/data/tables`);
  }

  loadTable(table: string, variable: string): Observable<ApiResponse<LoadResult>> {
    return this.http.post<ApiResponse<LoadResult>>(`${this.base}/api/data/load-table`, { table, variable });
  }
}
