import { Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges } from '@angular/core';
import { firstValueFrom, Subject, Subscription } from 'rxjs';

import { Aggregation, ColumnClassification, ColumnRole, ExcelProfileColumn } from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import { looksLikeAgingBucket, looksLikeMoneyByName, setMoneyColumns } from '../money-format';
import {
  detectReportType,
  evidenceText,
  REPORT_TYPE_LABELS,
  REPORT_TYPES,
  ReportDetection,
  ReportTypeChoice,
  templateRoles,
} from '../report-templates/report-templates';

export interface ProfileState {
  variable: string;
  columns: ExcelProfileColumn[];
}

const ROLE_LABELS: Record<ColumnRole, string> = {
  dimension: 'Dimensión (agrupar por esto)',
  metrica: 'Métrica (sumar/promediar)',
  fecha: 'Fecha',
  identificador: 'Identificador (no agrupar)',
  descartar: 'Descartar',
};

const ROLE_SHORT: Record<ColumnRole, { one: string; many: string }> = {
  dimension: { one: 'dimensión', many: 'dimensiones' },
  metrica: { one: 'métrica', many: 'métricas' },
  fecha: { one: 'fecha', many: 'fechas' },
  identificador: { one: 'identificador', many: 'identificadores' },
  descartar: { one: 'descartada', many: 'descartadas' },
};

const AGG_LABELS: Record<Aggregation, string> = {
  sum: 'Sumar',
  mean: 'Promediar',
  count: 'Contar filas',
};

// Names whose values are rates/prices or ages (days, terms): adding them up
// gives nonsense, the average is what a person expects.
const MEAN_HINT =
  /(precio|tarifa|tasa|porcentaje|promedio|%|margen|ratio|indice|índice|\bd[ií]as?\b|\bedad(es)?\b|\bplazos?\b)/i;

export function suggestAggregation(columnName: string): Aggregation {
  // An aging bucket ("1 - 30 días", "Más de 90") holds pesos: it adds up.
  if (looksLikeAgingBucket(columnName)) {
    return 'sum';
  }
  return MEAN_HINT.test(columnName) ? 'mean' : 'sum';
}

// Up to this many example values per column in step 2.
const MAX_EXAMPLES = 3;

const TYPE_LABELS: Record<string, string> = {
  categorica: 'texto',
  numerica: 'número',
  fecha: 'fecha',
  descartable: 'vacía',
};

/**
 * "Capa semántica": al subir el Excel se propone un rol por columna (Gemini,
 * con reglas fijas de respaldo - ver semantic_classifier.py) y el usuario
 * corrige con un clic. Confirmar dispara el catálogo automático
 * (analysis_catalog.py). Valida antes de enviar que haya al menos una
 * dimensión y una métrica - sin ellas el catálogo no puede generar nada - y
 * marca cuando la clasificación cambió después del último tablero generado.
 */
@Component({
  selector: 'app-column-classification',
  standalone: false,
  templateUrl: './column-classification.component.html',
  styleUrl: './column-classification.component.scss',
})
export class ColumnClassificationComponent implements OnChanges, OnDestroy {
  @Input() profile: ProfileState | null = null;
  // True while the dashboard for the last confirmation is being generated.
  @Input() busy = false;
  // The report type chosen before (a reload): selected again, with its roles.
  @Input() reportTypeToRestore: ReportTypeChoice | null = null;
  @Output() confirmed = new EventEmitter<ColumnClassification[]>();
  // «Tipo de reporte» (13-7): 'ninguno' = sin plantilla, todo como siempre.
  @Output() reportTypeChange = new EventEmitter<ReportTypeChoice>();

  readonly roleLabels = ROLE_LABELS;
  readonly roleOptions: ColumnRole[] = ['dimension', 'metrica', 'fecha', 'identificador', 'descartar'];
  readonly aggOptions: Aggregation[] = ['sum', 'mean', 'count'];
  readonly aggLabels = AGG_LABELS;
  readonly reportTypeOptions: ReportTypeChoice[] = ['ninguno', ...REPORT_TYPES];
  readonly reportTypeLabels = REPORT_TYPE_LABELS;

  // What the columns look like (fixed rules, never applied by itself).
  detected: ReportDetection | null = null;
  reportType: ReportTypeChoice = 'ninguno';
  offerDismissed = false;

  loading = false;
  usedAssistant = false;
  classifications: ColumnClassification[] = [];
  errorMessage: string | null = null;
  private suggested: ColumnClassification[] = [];
  // "Es dinero" per numeric column: suggested at upload (column name or a
  // "$" cell format in the file), corrected here. It rules everywhere -
  // tables, cards, charts, dashboard and the Excel download - through the
  // money registry (money-format.ts), which is updated on every change.
  money: Record<string, boolean> = {};
  private suggestedMoney: Record<string, boolean> = {};
  private confirmedSnapshot: string | null = null;
  // The roles just before a type was chosen: switching type or «Ninguno»
  // starts again from them, so one template never piles onto another.
  private beforeTemplate: ColumnClassification[] | null = null;
  private sub?: Subscription;
  // Fires when a suggestion request ends (ok or not): «Abrir tablero guardado» waits for it.
  private readonly suggestionDone = new Subject<void>();
  private destroyed = false;

  constructor(private notebook: NotebookService) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['profile'] && this.profile) {
      this.fetchSuggestion();
    }
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
    this.destroyed = true;
    // Whoever waits for the suggestion («Abrir tablero guardado») stops waiting.
    this.loading = false;
    this.suggestionDone.next();
  }

  fetchSuggestion(): void {
    // A newer file replaces any suggestion still in flight for the old one
    // (whoever waited for that one stops waiting: it will never arrive).
    this.sub?.unsubscribe();
    if (this.loading) {
      this.suggestionDone.next();
    }
    this.loading = true;
    this.errorMessage = null;
    this.classifications = [];
    this.confirmedSnapshot = null;
    this.detected = null;
    this.reportType = 'ninguno';
    this.beforeTemplate = null;
    this.offerDismissed = false;
    this.sub = this.notebook.classifyColumns().subscribe({
      next: (res) => {
        this.loading = false;
        const withAgg = res.data.classifications.map((c) =>
          c.role === 'metrica' ? { ...c, agg: c.agg ?? suggestAggregation(c.name) } : { ...c },
        );
        this.classifications = withAgg.map((c) => ({ ...c }));
        this.suggested = withAgg.map((c) => ({ ...c }));
        this.suggestedMoney = this.initialMoney();
        this.money = { ...this.suggestedMoney };
        this.publishMoney();
        this.usedAssistant = res.data.usedAssistant;
        this.detected = detectReportType(this.profile?.columns ?? [], this.suggested);
        const restore = this.reportTypeToRestore;
        if (restore && restore !== 'ninguno') {
          this.applyReportType(restore);
        }
        this.suggestionDone.next();
      },
      error: () => {
        this.loading = false;
        // The list keeps showing the type still kept in «Mi tablero».
        this.reportType = this.reportTypeToRestore ?? 'ninguno';
        this.errorMessage = 'No se pudo sugerir la clasificación de columnas.';
        this.suggestionDone.next();
      },
    });
  }

  // Only numeric columns can be money.
  isNumeric(name: string): boolean {
    return this.profile?.columns.find((c) => c.name === name)?.type === 'numerica';
  }

  setMoney(name: string, value: boolean): void {
    this.money = { ...this.money, [name]: value };
    this.publishMoney();
  }

  get moneyColumns(): string[] {
    return Object.keys(this.money).filter((name) => this.money[name]);
  }

  // The upload's suggestion; without one (older backend), the name. Aging
  // buckets ("Corriente", "1 - 30", "Más de 90") are pesos only when the
  // file already has another money column.
  private initialMoney(): Record<string, boolean> {
    const result: Record<string, boolean> = {};
    const numeric = (this.profile?.columns ?? []).filter((c) => c.type === 'numerica');
    for (const column of numeric) {
      result[column.name] = column.money ?? looksLikeMoneyByName(column.name);
    }
    if (numeric.some((c) => result[c.name])) {
      for (const column of numeric) {
        if (column.money === undefined && looksLikeAgingBucket(column.name)) {
          result[column.name] = true;
        }
      }
    }
    return result;
  }

  // "ej.: COSTA NORTE · CARIBE · CENTRO" - what the column holds, so the
  // role can be chosen without opening the file.
  examples(name: string): string | null {
    const samples = (this.profile?.columns.find((c) => c.name === name)?.sampleValues ?? [])
      .map((v) => String(v).trim())
      .filter((v) => v.length > 0)
      .slice(0, MAX_EXAMPLES);
    return samples.length ? samples.join(' · ') : null;
  }

  private publishMoney(): void {
    setMoneyColumns(this.moneyColumns);
  }

  typeOf(name: string): string | null {
    const type = this.profile?.columns.find((c) => c.name === name)?.type;
    return type ? (TYPE_LABELS[type] ?? type) : null;
  }

  count(role: ColumnRole): number {
    return this.classifications.filter((c) => c.role === role).length;
  }

  get roleSummary(): { role: ColumnRole; text: string }[] {
    return this.roleOptions
      .map((role) => ({ role, n: this.count(role) }))
      .filter((r) => r.n > 0)
      .map(({ role, n }) => ({ role, text: `${n} ${n === 1 ? ROLE_SHORT[role].one : ROLE_SHORT[role].many}` }));
  }

  get missing(): string | null {
    const dims = this.count('dimension');
    const mets = this.count('metrica');
    if (!dims && !mets) {
      return 'Marca al menos una columna como Dimensión y otra como Métrica.';
    }
    if (!dims) {
      return 'Falta una Dimensión: la columna por la que quieres agrupar (cliente, ciudad, producto…).';
    }
    if (!mets) {
      return 'Falta una Métrica: la columna numérica que quieres sumar (valor, cantidad…).';
    }
    return null;
  }

  get dirty(): boolean {
    return this.confirmedSnapshot !== null && this.confirmedSnapshot !== this.snapshot();
  }

  get modifiedFromSuggestion(): boolean {
    return this.classifications.some((c) => this.isChanged(c.name));
  }

  isChanged(name: string): boolean {
    const now = this.classifications.find((c) => c.name === name)?.role;
    const sug = this.suggested.find((s) => s.name === name);
    const cur = this.classifications.find((c) => c.name === name);
    const moneyChanged = !!this.money[name] !== !!this.suggestedMoney[name];
    return sug?.role !== now || (now === 'metrica' && sug?.agg !== cur?.agg) || moneyChanged;
  }

  setRole(name: string, role: ColumnRole): void {
    const entry = this.classifications.find((c) => c.name === name);
    if (entry) {
      entry.role = role;
      entry.agg = role === 'metrica' ? (entry.agg ?? suggestAggregation(name)) : undefined;
    }
  }

  setAgg(name: string, agg: Aggregation): void {
    const entry = this.classifications.find((c) => c.name === name);
    if (entry && entry.role === 'metrica') {
      entry.agg = agg;
    }
  }

  resetToSuggestion(): void {
    this.classifications = this.suggested.map((c) => ({ ...c }));
    this.money = { ...this.suggestedMoney };
    this.publishMoney();
    // Back to the suggestion also leaves the template.
    this.beforeTemplate = null;
    if (this.reportType !== 'ninguno') {
      this.reportType = 'ninguno';
      this.reportTypeChange.emit('ninguno');
    }
  }

  // --- Tipo de reporte (13-7) ---------------------------------------------

  /** «Parece un reporte de cartera por edades (por Corriente, 1 - 30, 31 - 60…)». */
  get offerText(): string | null {
    const d = this.detected;
    if (!d || this.offerDismissed || this.reportType !== 'ninguno') {
      return null;
    }
    return `Parece un reporte de ${REPORT_TYPE_LABELS[d.type].toLowerCase()} (por ${evidenceText(d.evidence)}).`;
  }

  useDetected(): void {
    if (this.detected) {
      this.chooseReportType(this.detected.type);
    }
  }

  dismissOffer(): void {
    this.offerDismissed = true;
  }

  /**
   * The list «Tipo de reporte»: a type applies its roles over the roles there
   * were before any type; «Ninguno» puts those roles back.
   */
  chooseReportType(choice: ReportTypeChoice): void {
    this.applyReportType(choice);
    this.reportTypeChange.emit(choice);
  }

  private applyReportType(choice: ReportTypeChoice): void {
    if (choice === this.reportType) {
      return;
    }
    const base = this.beforeTemplate ?? this.classifications.map((c) => ({ ...c }));
    this.reportType = choice;
    if (choice === 'ninguno') {
      this.classifications = base.map((c) => ({ ...c }));
      this.beforeTemplate = null;
      return;
    }
    this.beforeTemplate = base;
    this.classifications = templateRoles(choice, this.profile?.columns ?? [], base.map((c) => ({ ...c })));
  }

  /**
   * «Abrir tablero guardado» (13-8): waits for the suggestion, applies the
   * saved roles, summaries and «Es dinero» marks over the columns that exist
   * (the rest keep the suggestion; unknown names are ignored), selects the
   * report type without re-applying its roles, and confirms. Returns the
   * confirmed roles, or null when there is no suggestion or a Dimensión or
   * Métrica is missing (nothing is confirmed then).
   */
  async applyShared(
    roles: { name: string; role: ColumnRole; agg?: Aggregation }[],
    money: Record<string, boolean>,
    reportType: ReportTypeChoice | null = null,
  ): Promise<ColumnClassification[] | null> {
    const profile = this.profile;
    if (this.loading) {
      await firstValueFrom(this.suggestionDone);
    }
    // Gone, another file, or its suggestion still on the way: nothing is applied.
    if (this.destroyed || this.profile !== profile || this.loading || !this.classifications.length) {
      return null;
    }
    const byName = new Map(roles.map((r) => [r.name, r]));
    this.classifications = this.classifications.map((c) => {
      const saved = byName.get(c.name);
      if (!saved || !this.roleOptions.includes(saved.role)) {
        return { ...c };
      }
      const agg = saved.role === 'metrica' ? (saved.agg ?? c.agg ?? suggestAggregation(c.name)) : undefined;
      return { ...c, role: saved.role, agg };
    });
    const next = { ...this.money };
    for (const [name, value] of Object.entries(money)) {
      if (this.isNumeric(name)) {
        next[name] = value;
      }
    }
    this.money = next;
    this.publishMoney();
    // The saved roles already carry the template: only the list shows it.
    this.reportType = reportType ?? 'ninguno';
    this.beforeTemplate = null;
    if (this.missing) {
      return null;
    }
    // Not blocked by `busy`: an analysis still running is replaced by this one.
    this.confirmedSnapshot = this.snapshot();
    const confirmed = this.classifications.map((c) => ({ ...c }));
    this.confirmed.emit(confirmed);
    return confirmed;
  }

  confirm(): void {
    if (this.missing || this.busy) {
      return;
    }
    this.confirmedSnapshot = this.snapshot();
    this.confirmed.emit(this.classifications.map((c) => ({ ...c })));
  }

  private snapshot(): string {
    return JSON.stringify([
      this.classifications.map((c) => [c.name, c.role, c.agg ?? null]),
      this.moneyColumns.sort(),
    ]);
  }
}
