import { SessionService } from '../../core/session.service';
import { ExcelProfileColumn } from '../../models/api.models';
import { BoardStoreService } from './board-store.service';
import { BoardPiece, MAX_BOARD_PIECES, PieceSelection } from './board.models';

const COLUMNS: ExcelProfileColumn[] = [
  { name: 'Vendedor', type: 'categorica' },
  { name: 'Saldo', type: 'numerica' },
];
const PROFILE = { variable: 'df', columns: COLUMNS, rows: 10 };

const SELECTION: PieceSelection = {
  rows: 'Vendedor',
  columnsBy: null,
  valueColumn: 'Saldo',
  agg: 'sum',
  showPercent: true,
  topN: 20,
  dateColumns: [],
  chart: 'pareto',
  scatterX: null,
};

function piece(id: string, extra: Partial<BoardPiece> = {}): BoardPiece {
  return { id, kind: 'chart', title: `Pieza ${id}`, x: 0, y: 0, w: 6, h: 5, selection: { ...SELECTION }, ...extra };
}

function clearStorage(): void {
  try {
    localStorage.removeItem('sico-pandas-lab-board');
  } catch {
    // blocked
  }
}

describe('BoardStoreService.replaceAll (13-8)', () => {
  beforeEach(clearStorage);
  afterEach(clearStorage);

  it('replaces the board (never mixes), with new ids, and saves it', () => {
    const store = new BoardStoreService(new SessionService());
    store.start(PROFILE, false);
    store.addNote();
    const placed = store.replaceAll([piece('a', { x: 6, y: 2 }), piece('b')]);
    expect(store.count).toBe(2);
    expect(placed.map((p) => p.id)).not.toContain('a');
    expect(new Set(placed.map((p) => p.id)).size).toBe(2);
    expect(placed[0].x).toBe(6);
    expect(placed[0].y).toBe(2);
    // Vuelve tras recargar, como cualquier tablero guardado.
    const again = new BoardStoreService(new SessionService());
    expect(again.saved()?.pieces.map((p) => p.title)).toEqual(['Pieza a', 'Pieza b']);
  });

  it('drops damaged pieces and keeps at most 12', () => {
    const store = new BoardStoreService(new SessionService());
    store.start(PROFILE, false);
    const many = Array.from({ length: MAX_BOARD_PIECES + 2 }, (_, i) => piece(`p${i}`));
    const bad = { ...piece('x'), selection: { ...SELECTION, agg: 'eval' } } as unknown as BoardPiece;
    store.replaceAll([bad, ...many]);
    expect(store.count).toBe(MAX_BOARD_PIECES);
    expect(store.pieces[0].title).toBe('Pieza p0');
  });

  it('a damaged comment or highlight is cleaned, the piece stays', () => {
    const store = new BoardStoreService(new SessionService());
    store.start(PROFILE, false);
    const withJunk = piece('t', {
      kind: 'table',
      comment: { what: 42 } as never,
      selection: { ...SELECTION, format: { kind: 'nada' } as never },
    });
    const [kept] = store.replaceAll([withJunk]);
    expect(kept.comment).toBeUndefined();
    expect(kept.selection?.format ?? null).toBeNull();
  });
});
