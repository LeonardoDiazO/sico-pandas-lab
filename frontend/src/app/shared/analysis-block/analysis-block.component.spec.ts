import { SimpleChange } from '@angular/core';
import { Router } from '@angular/router';

import { NotebookDraftService } from '../../core/notebook-draft.service';
import { AnalysisBlock } from '../../models/api.models';
import { formatPct } from '../pareto-data';
import { AnalysisBlockComponent } from './analysis-block.component';

// A 90-value dimension folded by the backend into Top 10 + "Otros (80)".
function foldedBlock(extra: Partial<AnalysisBlock> = {}): AnalysisBlock {
  const records: Record<string, unknown>[] = [];
  let cum = 0;
  for (let i = 0; i < 10; i++) {
    cum += 5;
    records.push({ Cliente: `C${i}`, Saldo: `$ ${(1000 - i).toLocaleString('es-CO')}`, '% del total': '5,0 %', '% acumulado': `${cum},0 %` });
  }
  records.push({ Cliente: 'Otros (80)', Saldo: '$ 40.000', '% del total': '50,0 %', '% acumulado': '100,0 %' });
  return {
    tipo: 'pareto',
    titulo: 'Saldo por Cliente',
    dimension: 'Cliente',
    metrica: 'Saldo',
    insight: '23 de 90 categorías concentran el 80% del total.',
    topN: 10,
    valoresDistintos: 90,
    vitales: 23,
    gruposRanking: 90,
    resultado: { result_records: records } as never,
    ...extra,
  };
}

function make(bloque: AnalysisBlock): AnalysisBlockComponent {
  const c = new AnalysisBlockComponent({} as NotebookDraftService, {} as Router);
  c.bloque = bloque;
  c.ngOnChanges({ bloque: new SimpleChange(null, bloque, true) });
  return c;
}

describe('AnalysisBlockComponent', () => {
  it('reads the Spanish numbers of the table ("$ 1.000", "5,0 %")', () => {
    const c = make(foldedBlock());
    expect(c.rows[0].value).toBe(1000);
    expect(c.rows[0].pct).toBe(5);
    expect(c.rows[9].cum).toBe(50);
  });

  it('the "concentran el 80%" chip says the same number as the sentence when the tail is folded', () => {
    const c = make(foldedBlock());
    // Counting the folded rows would say 11 (10 + "Otros"); the sentence says 23.
    expect(c.rows.filter((r) => r.vital).length).toBe(11);
    expect(c.vitalCount).toBe(23);
  });

  it('without the backend count it counts the rows on screen', () => {
    const c = make(foldedBlock({ vitales: undefined }));
    expect(c.vitalCount).toBe(11);
  });

  it('the "all" option of a folded block says how many it shows, it does not promise every value', () => {
    const c = make(foldedBlock());
    const all = c.topNOptions.find((o) => o.value === null)!;
    expect(all.label).toBe('Las 11 (incluye «Otros»)');
    expect(all.label).not.toContain('Todas');
  });

  it('a block that is not folded keeps "Todas (n)"', () => {
    const records = Array.from({ length: 12 }, (_, i) => ({ Cliente: `C${i}`, Saldo: 100 - i }));
    const c = make(
      foldedBlock({ topN: null, valoresDistintos: 12, vitales: 8, resultado: { result_records: records } as never }),
    );
    expect(c.topNOptions.map((o) => o.label)).toEqual(['Top 5', 'Top 10', 'Todas (12)']);
  });

  it('says how many rows and how much the blank group leaves out of the ranking', () => {
    const c = make(
      foldedBlock({
        dimension: 'Representante legal',
        fueraDelRanking: [{ grupo: '(vacío)', valor: '$ 69.142.907', motivo: 'sin valor en la columna', filas: 34 }],
      }),
    );
    expect(c.outOfRankingNotes).toEqual(['34 filas sin Representante legal: $ 69.142.907 fuera del ranking']);
  });

  it('says why a negative group is out of the ranking', () => {
    const c = make(
      foldedBlock({ fueraDelRanking: [{ grupo: '0', valor: '-$ 18.000.000', motivo: 'neto ≤ 0', filas: 1 }] }),
    );
    expect(c.outOfRankingNotes).toEqual(['0 (neto ≤ 0, 1 fila): -$ 18.000.000 fuera del ranking']);
  });
});

describe('formatPct', () => {
  it('uses the Spanish comma and never shows 0 for a share above zero', () => {
    expect(formatPct(71.66)).toBe('71,7%');
    expect(formatPct(0.04)).toBe('<0,1 %');
    expect(formatPct(0)).toBe('0%');
  });

  it('"Ver filas" opens a category; "Otros" opens every folded group but the ones out of the ranking', () => {
    const c = make(foldedBlock({ fueraDelRanking: [{ grupo: '(vacío)', valor: '$ 5', motivo: 'sin valor en la columna' }] }));
    const asked: unknown[] = [];
    c.detailRequested.subscribe((r) => asked.push(r));
    c.openRows(c.rows[0]);
    c.openRows(c.rows[10]);
    expect(asked[0]).toEqual({ title: 'Cliente = C0', groups: [{ column: 'Cliente', group: 'C0' }], valueColumn: 'Saldo' });
    const rest = (asked[1] as { groups: { rest: string[] }[] }).groups[0].rest;
    expect(rest.length).toBe(11);
    expect(rest).toContain('(vacío)');
    expect(rest).not.toContain('Otros (80)');
    // Counting: no sum. A monthly trend never opens rows.
    const count = make(foldedBlock({ agg: 'count' }));
    count.detailRequested.subscribe((r) => asked.push(r));
    count.openRows(count.rows[0]);
    expect((asked[2] as { valueColumn: unknown }).valueColumn).toBeNull();
    const trend = make(foldedBlock({ tipo: 'tendencia' }));
    expect(trend.canOpenRows(trend.rows[0])).toBeFalse();
  });

  describe('cuadre al peso (13-2)', () => {
    const cuadre = {
      total: 50001,
      filas: 120,
      dinero: true,
      decimales: 0,
      sinNumero: 0,
      partes: [
        { tipo: 'mostrados' as const, etiqueta: 'Mostrados', grupos: 10, filas: 30, valor: 9951 },
        { tipo: 'otros' as const, etiqueta: 'Otros (80)', grupos: 80, filas: 80, valor: 40000 },
        { tipo: 'vacio' as const, etiqueta: 'Sin Cliente', grupos: 1, filas: 10, valor: 50 },
      ],
    };

    it('the card total is what its table shows (Mostrados + Otros) from the backend, not a sum of the rounded rows', () => {
      const c = make(foldedBlock({ cuadre }));
      expect(c.total).toBe(49951);
      // Two decimals: exact sum of the adjusted parts (no 0,1 + 0,2 drift).
      const dec = make(
        foldedBlock({
          cuadre: {
            ...cuadre,
            dinero: false,
            decimales: 2,
            total: 0.3,
            partes: [
              { tipo: 'mostrados' as const, etiqueta: 'Mostrados', grupos: 1, filas: 1, valor: 0.1 },
              { tipo: 'otros' as const, etiqueta: 'Otros (2)', grupos: 2, filas: 2, valor: 0.2 },
            ],
          },
        }),
      );
      expect(dec.total).toBe(0.3);
      // Without a cuadre (older backend) it still adds the rows on screen.
      expect(make(foldedBlock()).total).toBe(49955);
    });

    it('an average has no card total', () => {
      const c = make(foldedBlock({ agg: 'mean', cuadre: { ...cuadre, total: null } }));
      expect(c.total).toBeNull();
    });
  });
});
