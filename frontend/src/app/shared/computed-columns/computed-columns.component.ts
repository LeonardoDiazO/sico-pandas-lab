import { HttpErrorResponse } from '@angular/common/http';
import { Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, ViewChild } from '@angular/core';
import { Subscription } from 'rxjs';

import {
  ComputedColumnDef,
  ComputedOp,
  ComputedPreviewRow,
  ComputedUntil,
  ExcelProfileColumn,
} from '../../models/api.models';
import { NotebookService } from '../../notebook/services/notebook.service';
import { looksLikeMoney } from '../money-format';
import { localDate } from '../save-blob';
import {
  dateText,
  defaultMoney,
  describeDef,
  MAX_COMPUTED,
  MAX_COMPUTED_NAME,
  nameProblem,
  OP_LABELS,
  OPS,
  suggestedName,
} from './computed-columns-store';

/** La pantalla dice quién usa una columna («el filtro «Neto»», «la pieza «Saldo por zona»»). */
export type ComputedUsage = (name: string) => string[];

// Espera de la vista previa tras el último cambio (solo vale la última).
export const PREVIEW_DELAY_MS = 300;

interface ComputedProfile {
  variable: string;
  columns: ExcelProfileColumn[];
}

/**
 * «Columnas calculadas» del paso 4 (13-6): la lista en palabras («Neto =
 * Saldo − Valor»), «Agregar columna calculada», editar y borrar. El diálogo
 * guía la fórmula (una lista cerrada), sus columnas, una vista previa de 10
 * filas, el nombre, el uso y «Es dinero». Guardar emite la lista completa:
 * la pantalla la aplica en el servidor y avisa con `saving`/`saveError`.
 */
@Component({
  selector: 'app-computed-columns',
  standalone: false,
  templateUrl: './computed-columns.component.html',
  styleUrl: './computed-columns.component.scss',
})
export class ComputedColumnsComponent implements OnChanges, OnDestroy {
  // Perfil del paso 4 (tipos según los roles del paso 2 + calculadas).
  @Input() profile: ComputedProfile | null = null;
  @Input() columns: ComputedColumnDef[] = [];
  @Input() usage: ComputedUsage = () => [];
  @Input() saving = false;
  @Input() saveError: string | null = null;
  @Input() notes: string[] = [];
  @Output() save = new EventEmitter<ComputedColumnDef[]>();

  @ViewChild('dialogEl') private dialogEl?: ElementRef<HTMLDialogElement>;

  readonly ops = OPS;
  readonly opLabels = OP_LABELS;
  readonly maxComputed = MAX_COMPUTED;
  readonly maxName = MAX_COMPUTED_NAME;
  readonly uid = `cc-${Math.random().toString(36).slice(2, 9)}`;
  readonly describe = describeDef;

  // El diálogo: null = cerrado; -1 = nueva; i = editando la i-ésima.
  editing: number | null = null;
  op: ComputedOp = 'subtract';
  a: string | null = null;
  b: string | null = null;
  untilKind: ComputedUntil['kind'] = 'today';
  untilDate = '';
  untilColumn: string | null = null;
  name = '';
  nameEdited = false;
  role: 'metrica' | 'dimension' = 'metrica';
  money = false;
  moneyEdited = false;
  nameTouched = false;

  previewRows: ComputedPreviewRow[] = [];
  previewNotes: string[] = [];
  previewLoading = false;
  previewError: string | null = null;
  // El borrado bloqueado («en uso»): a qué columna y por qué.
  blocked: { name: string; text: string } | null = null;
  // La contadora pulsó «Crear»: el diálogo se cierra cuando la pantalla termina sin error.
  private awaitingSave = false;
  private previewTimer: ReturnType<typeof setTimeout> | null = null;
  private previewSub?: Subscription;
  private previewAttempt = 0;

  constructor(private notebook: NotebookService) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['saving'] && !this.saving && this.awaitingSave) {
      this.awaitingSave = false;
      if (!this.saveError) {
        this.close();
      }
    }
  }

  ngOnDestroy(): void {
    this.cancelPreview();
  }

  get today(): string {
    return localDate();
  }

  get todayText(): string {
    return dateText(this.today);
  }

  // --- columnas disponibles --------------------------------------------------

  /** Las columnas que puede usar la calculada en edición: las del archivo y las calculadas anteriores. */
  private get available(): ExcelProfileColumn[] {
    const cols = this.profile?.columns ?? [];
    const own = this.columns.map((c) => c.name);
    const limit = this.editing === null || this.editing < 0 ? own.length : this.editing;
    const allowed = new Set(own.slice(0, limit));
    return cols.filter((c) => !c.computed || allowed.has(c.name));
  }

  get numberColumns(): string[] {
    return this.available.filter((c) => c.type === 'numerica').map((c) => c.name);
  }

  get dateColumns(): string[] {
    return this.available.filter((c) => c.type === 'fecha').map((c) => c.name);
  }

  /** Por qué una fórmula no se puede elegir (o null). */
  opBlockedReason(op: ComputedOp): string | null {
    if (op === 'days') {
      return this.dateColumns.length ? null : 'Tu archivo no tiene columnas de fecha.';
    }
    return this.numberColumns.length >= 2 ? null : 'Hacen falta dos columnas de números.';
  }

  get operandOptions(): string[] {
    return this.op === 'days' ? this.dateColumns : this.numberColumns;
  }

  get bOptions(): string[] {
    return this.numberColumns.filter((c) => c !== this.a);
  }

  get untilColumnOptions(): string[] {
    return this.dateColumns.filter((c) => c !== this.a);
  }

  get aLabel(): string {
    return { subtract: 'A (a esta)', add: 'A', divide: 'A (lo que se divide)', percent: 'A (la parte)', days: 'Desde (fecha de inicio)' }[this.op];
  }

  get bLabel(): string {
    return { subtract: 'B (le resto esta)', add: 'B', divide: 'B (entre esta)', percent: 'B (el total)', days: '' }[this.op];
  }

  get addBlockedReason(): string | null {
    if (!this.profile) {
      return 'Sube un archivo para crear columnas.';
    }
    if (this.columns.length >= MAX_COMPUTED) {
      return `Puedes tener como máximo ${MAX_COMPUTED} columnas calculadas.`;
    }
    if (this.opBlockedReason('subtract') && this.opBlockedReason('days')) {
      return 'Tu archivo no tiene dos columnas de números ni columnas de fecha.';
    }
    return null;
  }

  // --- diálogo ---------------------------------------------------------------

  openNew(): void {
    if (this.addBlockedReason) {
      return;
    }
    this.blocked = null;
    this.editing = -1;
    this.op = this.opBlockedReason('subtract') ? 'days' : 'subtract';
    this.a = null;
    this.b = null;
    this.untilKind = 'today';
    this.untilDate = this.today;
    this.untilColumn = null;
    this.role = 'metrica';
    this.nameEdited = false;
    this.moneyEdited = false;
    this.nameTouched = false;
    this.fillOperands();
    this.showDialog();
  }

  openEdit(index: number): void {
    const def = this.columns[index];
    if (!def) {
      return;
    }
    this.blocked = null;
    this.editing = index;
    this.op = def.op;
    this.a = def.a;
    this.b = def.b ?? null;
    this.untilKind = def.until?.kind ?? 'today';
    this.untilDate = def.until?.date ?? this.today;
    this.untilColumn = def.until?.column ?? null;
    this.name = def.name;
    this.role = def.role;
    this.money = def.money;
    this.nameEdited = def.name !== suggestedName(def);
    this.moneyEdited = true;
    this.nameTouched = false;
    this.showDialog();
  }

  private showDialog(): void {
    const dialog = this.dialogEl?.nativeElement;
    if (dialog && !dialog.open && typeof dialog.showModal === 'function') {
      dialog.showModal();
    }
    this.schedulePreview(0);
  }

  close(): void {
    const dialog = this.dialogEl?.nativeElement;
    if (dialog?.open) {
      dialog.close();
    }
    this.onClosed();
  }

  onClosed(): void {
    this.editing = null;
    this.awaitingSave = false;
    this.cancelPreview();
    this.previewRows = [];
    this.previewNotes = [];
    this.previewError = null;
  }

  onDialogClick(event: MouseEvent): void {
    if (event.target === this.dialogEl?.nativeElement) {
      this.close();
    }
  }

  /** Las columnas por defecto de una fórmula: las primeras que sirven. */
  private fillOperands(): void {
    const options = this.operandOptions;
    if (!this.a || !options.includes(this.a)) {
      this.a = options[0] ?? null;
    }
    if (this.op === 'days') {
      if (this.untilKind === 'column' && (!this.untilColumn || !this.untilColumnOptions.includes(this.untilColumn))) {
        this.untilColumn = this.untilColumnOptions[0] ?? null;
      }
    } else if (!this.b || !this.bOptions.includes(this.b)) {
      this.b = this.bOptions[0] ?? null;
    }
    this.refreshDefaults();
  }

  setOp(op: ComputedOp): void {
    if (this.opBlockedReason(op)) {
      return;
    }
    this.op = op;
    this.fillOperands();
    this.schedulePreview();
  }

  setA(value: string): void {
    this.a = value;
    this.fillOperands();
    this.schedulePreview();
  }

  setB(value: string): void {
    this.b = value;
    this.refreshDefaults();
    this.schedulePreview();
  }

  setUntilKind(kind: ComputedUntil['kind']): void {
    this.untilKind = kind;
    this.fillOperands();
    this.schedulePreview();
  }

  setUntilDate(value: string): void {
    this.untilDate = value;
    this.refreshDefaults();
    this.schedulePreview();
  }

  setUntilColumn(value: string): void {
    this.untilColumn = value;
    this.refreshDefaults();
    this.schedulePreview();
  }

  setName(value: string): void {
    this.name = value;
    this.nameEdited = true;
    this.nameTouched = true;
  }

  setMoney(value: boolean): void {
    this.money = value;
    this.moneyEdited = true;
  }

  /** El nombre y «Es dinero» siguen a la fórmula mientras no se editen. */
  private refreshDefaults(): void {
    const draft = this.draftOperands();
    if (!this.nameEdited) {
      this.name = draft ? suggestedName(draft) : '';
    }
    if (!this.moneyEdited) {
      this.money = defaultMoney(this.op, !!this.a && looksLikeMoney(this.a), !!this.b && looksLikeMoney(this.b));
    }
  }

  private draftOperands(): Omit<ComputedColumnDef, 'name' | 'role' | 'money'> | null {
    if (!this.a) {
      return null;
    }
    if (this.op === 'days') {
      const until: ComputedUntil =
        this.untilKind === 'date'
          ? { kind: 'date', date: this.untilDate }
          : this.untilKind === 'column'
            ? { kind: 'column', column: this.untilColumn ?? undefined }
            : { kind: 'today' };
      return { op: 'days', a: this.a, until };
    }
    return this.b ? { op: this.op, a: this.a, b: this.b } : null;
  }

  /** La definición que se está armando, o null si falta algo. */
  get draft(): ComputedColumnDef | null {
    const ops = this.draftOperands();
    if (!ops) {
      return null;
    }
    if (ops.op === 'days' && ops.until?.kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(ops.until.date ?? '')) {
      return null;
    }
    if (ops.op === 'days' && ops.until?.kind === 'column' && !ops.until.column) {
      return null;
    }
    return { ...ops, name: this.name.trim(), role: this.role, money: this.money };
  }

  /** La lista completa con la definición en edición puesta en su lugar. */
  private listWith(def: ComputedColumnDef): ComputedColumnDef[] {
    if (this.editing === null || this.editing < 0) {
      return [...this.columns, def];
    }
    return this.columns.map((c, i) => (i === this.editing ? def : c));
  }

  private get editingIndex(): number {
    return this.editing === null || this.editing < 0 ? this.columns.length : this.editing;
  }

  get nameError(): string | null {
    const others = this.columns.filter((_c, i) => i !== this.editing).map((c) => c.name);
    const base = (this.profile?.columns ?? []).filter((c) => !c.computed).map((c) => c.name);
    const problem = nameProblem(this.name, [...base, ...others]);
    if (problem) {
      return problem;
    }
    const original = this.editing !== null && this.editing >= 0 ? this.columns[this.editing]?.name : null;
    if (original && original !== this.name.trim()) {
      const users = this.usage(original);
      if (users.length) {
        return `No se puede cambiar el nombre: la usa ${joinUsers(users)}.`;
      }
    }
    return null;
  }

  /**
   * Cambiar «Uso» cambia el tipo de la columna (número ↔ grupo): un filtro
   * de rango, una pieza o una calculada que la usan dejarían de servir.
   */
  get roleError(): string | null {
    const original = this.editing !== null && this.editing >= 0 ? this.columns[this.editing] : null;
    if (!original || original.role === this.role) {
      return null;
    }
    const users = this.usage(original.name);
    return users.length ? `No se puede cambiar el uso: la usa ${joinUsers(users)}.` : null;
  }

  get saveBlockedReason(): string | null {
    if (this.saving) {
      return 'Guardando…';
    }
    if (!this.draft) {
      return 'Elige las columnas de la fórmula.';
    }
    return this.nameError ?? this.roleError;
  }

  submit(): void {
    this.nameTouched = true;
    const def = this.draft;
    if (!def || this.saveBlockedReason) {
      return;
    }
    this.awaitingSave = true;
    this.save.emit(this.listWith(def));
  }

  remove(index: number): void {
    const def = this.columns[index];
    if (!def || this.saving) {
      return;
    }
    const users = this.usage(def.name);
    if (users.length) {
      this.blocked = { name: def.name, text: `No se puede borrar «${def.name}»: la usa ${joinUsers(users)}. Quítala de ahí primero.` };
      return;
    }
    this.blocked = null;
    this.save.emit(this.columns.filter((_c, i) => i !== index));
  }

  // --- vista previa ----------------------------------------------------------

  private cancelPreview(): void {
    if (this.previewTimer) {
      clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    this.previewSub?.unsubscribe();
    this.previewAttempt++;
    this.previewLoading = false;
  }

  schedulePreview(delay = PREVIEW_DELAY_MS): void {
    this.cancelPreview();
    if (this.editing === null) {
      return;
    }
    this.previewLoading = !!this.draft;
    this.previewTimer = setTimeout(() => this.loadPreview(), delay);
  }

  retryPreview(): void {
    this.schedulePreview(0);
  }

  private loadPreview(): void {
    this.previewTimer = null;
    const def = this.draft;
    if (!def || !this.profile) {
      this.previewLoading = false;
      this.previewRows = [];
      this.previewNotes = [];
      return;
    }
    const attempt = ++this.previewAttempt;
    this.previewLoading = true;
    this.previewError = null;
    this.previewSub = this.notebook
      .previewComputedColumn(this.profile.variable, this.listWith(def), this.editingIndex, this.today)
      .subscribe({
        next: (res) => {
          if (attempt !== this.previewAttempt) {
            return;
          }
          this.previewLoading = false;
          const data = res.data;
          if (!data || data.error) {
            this.previewRows = [];
            this.previewNotes = [];
            this.previewError = data?.error?.message ?? 'No se pudo calcular la vista previa.';
            return;
          }
          this.previewRows = data.records;
          this.previewNotes = data.notes;
        },
        error: (err: HttpErrorResponse) => {
          if (attempt !== this.previewAttempt) {
            return;
          }
          this.previewLoading = false;
          this.previewRows = [];
          this.previewNotes = [];
          this.previewError =
            (typeof err.error?.message === 'string' ? err.error.message : null) ??
            'No se pudo calcular la vista previa. Revisa tu conexión.';
        },
      });
  }

  /**
   * El resultado de una fila como se verá en tablas y tablero: con «$» si es
   * dinero y si no, el número (el porcentaje son puntos: 25 = 25 %, sin el
   * signo, igual que en las tablas).
   */
  resultText(value: number | null): string {
    if (value === null || value === undefined || !Number.isFinite(value)) {
      return '(vacía)';
    }
    if (this.money) {
      return `$ ${Math.round(value).toLocaleString('es-CO')}`;
    }
    return value.toLocaleString('es-CO', { maximumFractionDigits: 2 });
  }

  get untilText(): string {
    return this.untilKind === 'date' && this.untilDate ? dateText(this.untilDate) : `hoy (${dateText(this.today)})`;
  }

  get bHeader(): string {
    if (this.op === 'days') {
      return this.untilKind === 'column' ? (this.untilColumn ?? 'Hasta') : 'Hasta';
    }
    return this.b ?? 'B';
  }

  bCell(row: ComputedPreviewRow): string {
    if (this.op === 'days' && this.untilKind !== 'column') {
      return this.untilText;
    }
    return row.b ?? '';
  }

  roleText(def: ComputedColumnDef): string {
    return def.role === 'metrica' ? 'Para sumar o promediar' : 'Para agrupar';
  }

  trackDef = (_: number, def: ComputedColumnDef) => def.name;
}

/** «el filtro «Neto» y la pieza «Saldo»». */
export function joinUsers(users: string[]): string {
  if (users.length <= 1) {
    return users[0] ?? '';
  }
  return `${users.slice(0, -1).join(', ')} y ${users[users.length - 1]}`;
}
