import { ColumnClassification, ColumnRole, ExcelProfileColumn } from '../../models/api.models';
import { detectReportType, templatePins, templateRoles } from './report-templates';

type Col = [string, ExcelProfileColumn['type'], number, ColumnRole];

function profileOf(cols: Col[]): { columns: ExcelProfileColumn[]; classifications: ColumnClassification[] } {
  return {
    columns: cols.map(([name, type, uniqueRatio]) => ({ name, type, uniqueRatio })),
    classifications: cols.map(([name, , , role]) => (role === 'metrica' ? { name, role, agg: 'sum' } : { name, role })),
  };
}

// Perfil real de cxc_rptvzd_ADMON.xls (519 filas) con los roles de las reglas fijas.
const CARTERA: Col[] = [
  ['Zn', 'categorica', 0.0058, 'dimension'],
  ['Zona', 'categorica', 0.0058, 'dimension'],
  ['Subz', 'categorica', 0.0173, 'dimension'],
  ['Subzona', 'categorica', 0.0173, 'dimension'],
  ['Codigo', 'categorica', 0.1888, 'dimension'],
  ['Suc', 'categorica', 0.0039, 'dimension'],
  ['Razon Social', 'categorica', 0.1869, 'dimension'],
  ['Representante legal', 'categorica', 0.1856, 'dimension'],
  ['Tp', 'categorica', 0.0096, 'dimension'],
  ['Documento', 'categorica', 0.9961, 'identificador'],
  ['Linea', 'categorica', 0.025, 'dimension'],
  ['Fecha', 'fecha', 0.6609, 'fecha'],
  ['F.Vencto', 'fecha', 0.763, 'fecha'],
  ['Dias', 'numerica', 0.6609, 'metrica'],
  ['Corriente', 'numerica', 0.0019, 'metrica'],
  ['1 - 30', 'numerica', 0.0751, 'metrica'],
  ['31 - 60', 'numerica', 0.0462, 'metrica'],
  ['61 - 90', 'numerica', 0.0424, 'metrica'],
  ['Más de 90', 'numerica', 0.4143, 'metrica'],
  ['Saldo', 'numerica', 0.499, 'metrica'],
  ['Valor', 'numerica', 0.422, 'metrica'],
  ['Detalle', 'categorica', 0.7881, 'identificador'],
  ['Direccion', 'categorica', 0.1869, 'identificador'],
  ['Vd', 'categorica', 0.0193, 'dimension'],
  ['Nombre vendedor', 'categorica', 0.0193, 'dimension'],
];

// Perfil real de est_proveedorvdart_admon.xls (sin fecha).
const VENTAS: Col[] = [
  ['proveedor Codigo', 'categorica', 0.0692, 'dimension'],
  ['Proveedor Descripcion', 'categorica', 0.0681, 'identificador'],
  ['Vdor', 'categorica', 0.0099, 'dimension'],
  ['Vendedor Descripcion', 'categorica', 0.0099, 'identificador'],
  ['Articulo', 'categorica', 0.598, 'dimension'],
  ['Articulo Descripcion', 'categorica', 0.5931, 'identificador'],
  ['Cantidad Venta', 'numerica', 0.2916, 'metrica'],
  ['Cantidad Devolucion', 'numerica', 0.0016, 'metrica'],
  ['Cantidad Total', 'numerica', 0.2916, 'metrica'],
  ['Valor Gravado', 'numerica', 0.9012, 'metrica'],
  ['Valor Excluido', 'numerica', 0.0016, 'metrica'],
  ['Valor Descuento', 'numerica', 0.1104, 'metrica'],
  ['Venta I.V.A.', 'numerica', 0.916, 'metrica'],
  ['Venta Neta', 'numerica', 0.916, 'metrica'],
  ['Valor Devolucion', 'numerica', 0.0016, 'metrica'],
  ['Descuento Devolucion', 'numerica', 0.0016, 'metrica'],
  ['Devolucion I.V.A.', 'categorica', 0.0016, 'dimension'],
  ['Devolucion Neta', 'categorica', 0.0016, 'dimension'],
  ['N E T O', 'numerica', 0.916, 'metrica'],
];

const GASTOS: Col[] = [
  ['Concepto', 'categorica', 0.05, 'dimension'],
  ['Gasto mes', 'numerica', 0.8, 'metrica'],
  ['Fecha', 'fecha', 0.3, 'fecha'],
];

const NADA: Col[] = [
  ['A', 'categorica', 0.1, 'dimension'],
  ['B', 'categorica', 0.2, 'dimension'],
  ['Medida 1', 'numerica', 0.5, 'metrica'],
];

describe('report-templates (13-7)', () => {
  describe('detectReportType', () => {
    it('cartera: two or more aging buckets', () => {
      const p = profileOf(CARTERA);
      expect(detectReportType(p.columns, p.classifications)).toEqual({
        type: 'cartera',
        evidence: ['Corriente', '1 - 30', '31 - 60', '61 - 90', 'Más de 90'],
      });
    });

    it('ventas: a métrica named venta (the value-looking one first)', () => {
      const p = profileOf(VENTAS);
      const found = detectReportType(p.columns, p.classifications);
      expect(found?.type).toBe('ventas');
      expect(found?.evidence[0]).toBe('Venta Neta');
    });

    it('gastos: invented columns', () => {
      const p = profileOf(GASTOS);
      expect(detectReportType(p.columns, p.classifications)).toEqual({ type: 'gastos', evidence: ['Gasto mes'] });
    });

    it('nothing fits: null', () => {
      const p = profileOf(NADA);
      expect(detectReportType(p.columns, p.classifications)).toBeNull();
    });

    it('several fit: cartera first, then ventas, then gastos', () => {
      const both = profileOf([
        ['1 - 30', 'numerica', 0.1, 'metrica'],
        ['31 - 60', 'numerica', 0.1, 'metrica'],
        ['Venta', 'numerica', 0.5, 'metrica'],
      ]);
      expect(detectReportType(both.columns, both.classifications)?.type).toBe('cartera');
      const salesAndCosts = profileOf([
        ['Costo', 'numerica', 0.5, 'metrica'],
        ['Ingresos', 'numerica', 0.5, 'metrica'],
      ]);
      expect(detectReportType(salesAndCosts.columns, salesAndCosts.classifications)?.type).toBe('ventas');
    });

    it('a single bucket, or a text column named «Venta», is not enough', () => {
      const p = profileOf([
        ['1 - 30', 'numerica', 0.1, 'metrica'],
        ['Venta', 'categorica', 0.1, 'dimension'],
      ]);
      expect(detectReportType(p.columns, p.classifications)).toBeNull();
    });
  });

  describe('templateRoles', () => {
    it('ventas: the readable names become dimensions and the value a summed métrica', () => {
      const p = profileOf(VENTAS);
      const roles = templateRoles('ventas', p.columns, p.classifications);
      const role = (n: string) => roles.find((c) => c.name === n);
      expect(role('Proveedor Descripcion')?.role).toBe('dimension');
      expect(role('Vendedor Descripcion')?.role).toBe('dimension');
      expect(role('Articulo Descripcion')?.role).toBe('dimension');
      expect(role('Venta Neta')).toEqual({ name: 'Venta Neta', role: 'metrica', agg: 'sum' });
      // Nothing else moves.
      expect(role('Devolucion Neta')?.role).toBe('dimension');
      expect(roles.length).toBe(p.classifications.length);
    });

    it('cartera: buckets and Saldo become summed métricas', () => {
      const p = profileOf(CARTERA.map(([n, t, u, r]): Col => [n, t, u, t === 'numerica' ? 'descartar' : r]));
      const roles = templateRoles('cartera', p.columns, p.classifications);
      for (const name of ['Corriente', '1 - 30', '31 - 60', '61 - 90', 'Más de 90', 'Saldo']) {
        expect(roles.find((c) => c.name === name)).toEqual({ name, role: 'metrica', agg: 'sum' });
      }
      expect(roles.find((c) => c.name === 'Dias')?.role).toBe('descartar');
      expect(roles.find((c) => c.name === 'Valor')?.role).toBe('descartar');
    });

    it('a text column is never made a métrica, a near-unique description is never a dimension', () => {
      const p = profileOf([
        ['Venta total', 'categorica', 0.3, 'identificador'],
        ['Descripcion', 'categorica', 0.95, 'identificador'],
      ]);
      expect(templateRoles('ventas', p.columns, p.classifications)).toEqual(p.classifications);
    });
  });

  describe('templatePins', () => {
    it('cartera: total, edades table (5 buckets), ranking and pareto', () => {
      const p = profileOf(CARTERA);
      const pins = templatePins('cartera', { columns: p.columns, rows: 519 }, p.classifications, []);
      expect(pins.map((x) => [x.kind, x.title])).toEqual([
        ['kpi', 'Total de Saldo'],
        ['table', 'Edades por Razon Social'],
        ['chart', 'Saldo por Razon Social: 10 primeros'],
        ['chart', 'Pareto de Saldo por Nombre vendedor'],
      ]);
      const table = pins[1].selection;
      expect(table.values).toEqual(['Corriente', '1 - 30', '31 - 60', '61 - 90', 'Más de 90']);
      expect(table.valueColumn).toBe('Corriente');
      expect(table.columnsBy).toBeNull();
      expect(pins[0].selection.group).toBeNull();
      expect(pins[3].selection.chart).toBe('pareto');
      expect(pins.every((x) => x.selection.dateColumns.join() === 'Fecha,F.Vencto')).toBeTrue();
    });

    it('cartera with more than 6 buckets: the first 6 in file order', () => {
      const names = ['Corriente', '1 - 30', '31 - 60', '61 - 90', '91 - 120', '121 - 180', 'Más de 180'];
      const p = profileOf([
        ['Cliente', 'categorica', 0.1, 'dimension'],
        ...names.map((n): Col => [n, 'numerica', 0.1, 'metrica']),
        ['Saldo', 'numerica', 0.5, 'metrica'],
      ]);
      const pins = templatePins('cartera', { columns: p.columns, rows: 100 }, p.classifications, []);
      expect(pins.find((x) => x.kind === 'table')?.selection.values).toEqual(names.slice(0, 6));
    });

    it('ventas (after the template roles): no date, no trend', () => {
      const p = profileOf(VENTAS);
      const roles = templateRoles('ventas', p.columns, p.classifications);
      const pins = templatePins('ventas', { columns: p.columns, rows: 608 }, roles, []);
      expect(pins.map((x) => x.title)).toEqual([
        'Total de Venta Neta',
        'Venta Neta por Proveedor Descripcion: 10 primeros',
        'Pareto de Venta Neta por Vendedor Descripcion',
      ]);
    });

    it('gastos: total, pareto, monthly trend and table', () => {
      const p = profileOf(GASTOS);
      const pins = templatePins('gastos', { columns: p.columns, rows: 60 }, p.classifications, []);
      expect(pins.map((x) => [x.kind, x.selection.chart, x.selection.rows])).toEqual([
        ['kpi', 'ranking', 'Concepto'],
        ['chart', 'pareto', 'Concepto'],
        ['chart', 'tendencia', 'Fecha'],
        ['table', 'ranking', 'Concepto'],
      ]);
    });

    it('chosen by hand on a file without detection: the pieces without a column are left out', () => {
      const p = profileOf(NADA);
      const pins = templatePins('ventas', { columns: p.columns, rows: 50 }, p.classifications, []);
      // Value: the first métrica; dimension: the one with fewer distinct values.
      expect(pins.map((x) => x.title)).toEqual([
        'Total de Medida 1',
        'Medida 1 por A: 10 primeros',
        'Pareto de Medida 1 por B',
      ]);
    });

    it('without a métrica nothing can be built', () => {
      const p = profileOf([['A', 'categorica', 0.1, 'dimension']]);
      expect(templatePins('ventas', { columns: p.columns, rows: 50 }, p.classifications, [])).toEqual([]);
    });

    it('a métrica role on a text column is never used as the value', () => {
      const p = profileOf([
        ['Cliente', 'categorica', 0.1, 'dimension'],
        ['Venta', 'categorica', 0.3, 'metrica'],
      ]);
      expect(templatePins('ventas', { columns: p.columns, rows: 50 }, p.classifications, [])).toEqual([]);
    });

    it('without a value word: the first métrica marked as money', () => {
      const p = profileOf([
        ['Cliente', 'categorica', 0.1, 'dimension'],
        ['Unidades', 'numerica', 0.3, 'metrica'],
        ['Importe', 'numerica', 0.3, 'metrica'],
      ]);
      const pins = templatePins('gastos', { columns: p.columns, rows: 50 }, p.classifications, ['Importe']);
      expect(pins[0].selection.valueColumn).toBe('Importe');
      expect(pins.map((x) => x.title)).toEqual([
        'Total de Importe',
        'Pareto de Importe por Cliente',
        'Importe por Cliente',
      ]);
    });

    it('a units column with the type word is never the value', () => {
      const p = profileOf([
        ['Cliente', 'categorica', 0.1, 'dimension'],
        ['Venta unidades', 'numerica', 0.3, 'metrica'],
        ['Und venta', 'numerica', 0.3, 'metrica'],
        ['Venta', 'numerica', 0.4, 'metrica'],
      ]);
      const pins = templatePins('ventas', { columns: p.columns, rows: 50 }, p.classifications, []);
      expect(pins[0].selection.valueColumn).toBe('Venta');
      expect(templateRoles('ventas', p.columns, p.classifications).find((c) => c.name === 'Venta unidades')?.role).toBe(
        'metrica',
      ); // keeps its role; it just isn't «the value»
    });

    it('a dimension with a single value is never used to group, even with a preferred word', () => {
      const p = profileOf([
        ['Zona', 'categorica', 0.01, 'dimension'], // 1 de 100 filas: un solo valor
        ['Producto', 'categorica', 0.2, 'dimension'],
        ['Venta', 'numerica', 0.5, 'metrica'],
      ]);
      const pins = templatePins('ventas', { columns: p.columns, rows: 100 }, p.classifications, []);
      expect(pins.some((x) => x.selection.rows === 'Zona')).toBeFalse();
      expect(pins[1].selection.rows).toBe('Producto');
    });

    it('the total figure is built even without a dimension or a date', () => {
      const p = profileOf([
        ['Codigo', 'categorica', 0.95, 'identificador'],
        ['Venta', 'numerica', 0.5, 'metrica'],
      ]);
      const pins = templatePins('ventas', { columns: p.columns, rows: 100 }, p.classifications, []);
      expect(pins.map((x) => [x.kind, x.title, x.selection.rows])).toEqual([['kpi', 'Total de Venta', 'Codigo']]);
    });

    it('cartera without a non-bucket métrica: only the edades table, never a bucket as the total', () => {
      const p = profileOf(CARTERA.map(([n, t, u, r]): Col => [n, t, u, ['Saldo', 'Valor', 'Dias'].includes(n) ? 'descartar' : r]));
      const pins = templatePins('cartera', { columns: p.columns, rows: 519 }, p.classifications, ['Corriente']);
      expect(pins.map((x) => x.title)).toEqual(['Edades por Razon Social']);
    });

    it('uses the confirmed roles, not the template ones', () => {
      const p = profileOf(CARTERA);
      const roles = templateRoles('cartera', p.columns, p.classifications).map((c) =>
        c.name === 'Razon Social' ? { ...c, role: 'descartar' as ColumnRole } : c,
      );
      const pins = templatePins('cartera', { columns: p.columns, rows: 519 }, roles, []);
      expect(pins.some((x) => x.selection.rows === 'Razon Social')).toBeFalse();
    });
  });
});
