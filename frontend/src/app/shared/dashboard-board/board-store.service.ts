import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

import { SessionService } from '../../core/session.service';
import { getMoneyColumns } from '../money-format';
import { sanitizeTableFormat, TableFormat } from '../table-format/table-format';
import { PieceComment } from '../../models/api.models';
import {
  BoardPiece,
  cleanComment,
  BoardPin,
  BoardProfile,
  DEFAULT_SIZES,
  fileKeyOf,
  firstFreeSlot,
  isBoardPiece,
  isBoardProfile,
  MAX_BOARD_PIECES,
  readingOrder,
} from './board.models';

/** What is kept in localStorage: the board of ONE file of ONE session. */
export interface SavedBoard {
  session: string | null;
  fileKey: string;
  profile: BoardProfile;
  money: string[] | null;
  pieces: BoardPiece[];
}

/** Una pieza leída del almacenamiento con su «Resaltar» válido (o null). */
function cleanFormat(piece: BoardPiece): BoardPiece {
  const s = piece.selection;
  if (!s || s.format === undefined) {
    return piece;
  }
  const format = piece.kind === 'table' ? sanitizeTableFormat(s.format) : null;
  return { ...piece, selection: { ...s, format } };
}

/** Un comentario dañado se descarta; la pieza se conserva (13-7). Las notas no llevan. */
function cleanPieceComment(piece: BoardPiece): BoardPiece {
  if (piece.comment === undefined) {
    return piece;
  }
  const { comment, ...rest } = piece;
  const clean = piece.kind === 'note' ? undefined : cleanComment(comment);
  return clean ? { ...rest, comment: clean } : rest;
}

let nextId = 0;
function newId(): string {
  nextId += 1;
  return `p${Date.now().toString(36)}${nextId}`;
}

/**
 * "Mi tablero" pieces, kept only in this browser for the current session
 * and file: they survive moving between steps or reloading the page, and a
 * different file starts an empty board. Never sent to the server as a board
 * (only as an Excel download). localStorage may be blocked (private window,
 * policy): every access is wrapped and memory is enough then.
 */
@Injectable({ providedIn: 'root' })
export class BoardStoreService {
  private readonly key = 'sico-pandas-lab-board';
  readonly pieces$ = new BehaviorSubject<BoardPiece[]>([]);
  private profile: BoardProfile | null = null;
  // The board was saved in another server session: its data is gone.
  sessionLost = false;

  constructor(private session: SessionService) {}

  get pieces(): BoardPiece[] {
    return this.pieces$.value;
  }

  get count(): number {
    return this.pieces.length;
  }

  get full(): boolean {
    return this.count >= MAX_BOARD_PIECES;
  }

  /** The saved board, if any (to bring it back after a reload). */
  saved(): SavedBoard | null {
    try {
      const raw = localStorage.getItem(this.key);
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw) as SavedBoard;
      const valid =
        !!parsed &&
        typeof parsed.fileKey === 'string' &&
        isBoardProfile(parsed.profile) &&
        Array.isArray(parsed.pieces) &&
        parsed.pieces.length <= MAX_BOARD_PIECES &&
        parsed.pieces.every(isBoardPiece) &&
        (parsed.money === null || parsed.money === undefined || (Array.isArray(parsed.money) && parsed.money.every((m) => typeof m === 'string')));
      if (!valid) {
        // An old or damaged board: dropped instead of breaking step 4.
        this.discard();
        return null;
      }
      // «Resaltar» viejo o dañado: la pieza carga sin resaltado (13-3).
      const pieces = parsed.pieces.map(cleanFormat).map(cleanPieceComment);
      return { ...parsed, pieces, money: parsed.money ?? null, session: parsed.session ?? null };
    } catch {
      this.discard();
      return null;
    }
  }

  private discard(): void {
    try {
      localStorage.removeItem(this.key);
    } catch {
      // nothing saved
    }
  }

  /**
   * A file is now in use. `keepIfSameFile`: keep the saved board when it
   * belongs to this same file and session (the screen was opened after the
   * upload); otherwise (a new upload) the board starts empty.
   */
  start(profile: BoardProfile, keepIfSameFile: boolean): void {
    this.profile = profile;
    this.sessionLost = false;
    const saved = keepIfSameFile ? this.saved() : null;
    const same = !!saved && saved.fileKey === fileKeyOf(profile) && saved.session === this.session.token;
    this.pieces$.next(same ? saved!.pieces : []);
    this.persist();
  }

  /** After a reload: the saved board comes back as it was. */
  resume(saved: SavedBoard): void {
    this.profile = saved.profile;
    this.sessionLost = saved.session !== this.session.token;
    this.pieces$.next(saved.pieces);
  }

  /** The session or the file is gone: empty board, nothing saved. */
  clear(): void {
    this.profile = null;
    this.sessionLost = false;
    this.pieces$.next([]);
    try {
      localStorage.removeItem(this.key);
    } catch {
      // nothing saved
    }
  }

  add(pin: BoardPin): BoardPiece | null {
    if (this.full) {
      return null;
    }
    const piece = this.placed(pin, this.pieces);
    this.set([...this.pieces, piece]);
    return piece;
  }

  /** Room left on the board (MAX_BOARD_PIECES minus the pieces). */
  get free(): number {
    return Math.max(0, MAX_BOARD_PIECES - this.count);
  }

  /**
   * «Tablero listo» (13-7): every pin or none. Never replaces a piece; when
   * they don't all fit, nothing is added and null is returned.
   */
  addMany(pins: BoardPin[]): BoardPiece[] | null {
    if (!pins.length || pins.length > this.free) {
      return null;
    }
    const all = [...this.pieces];
    const added: BoardPiece[] = [];
    for (const pin of pins) {
      const piece = this.placed(pin, all);
      all.push(piece);
      added.push(piece);
    }
    this.set(all);
    return added;
  }

  /**
   * «Abrir tablero guardado» (13-8): the board is replaced (never mixed).
   * Each piece is checked again, at most 12 are kept and they get new ids.
   */
  replaceAll(pieces: BoardPiece[]): BoardPiece[] {
    const next = pieces
      .filter(isBoardPiece)
      .slice(0, MAX_BOARD_PIECES)
      .map(cleanFormat)
      .map(cleanPieceComment)
      .map((p) => ({ ...p, id: newId() }));
    this.sessionLost = false;
    this.set(next);
    return next;
  }

  private placed(pin: BoardPin, pieces: BoardPiece[]): BoardPiece {
    const size = DEFAULT_SIZES[pin.kind];
    return {
      id: newId(),
      kind: pin.kind,
      title: pin.title,
      defaultTitle: pin.title,
      ...firstFreeSlot(pieces, size.w, size.h),
      ...size,
      selection: { ...pin.selection },
    };
  }

  addNote(): BoardPiece | null {
    if (this.full) {
      return null;
    }
    const size = DEFAULT_SIZES.note;
    const piece: BoardPiece = {
      id: newId(),
      kind: 'note',
      title: 'Nota',
      text: '',
      ...firstFreeSlot(this.pieces, size.w, size.h),
      ...size,
    };
    this.set([...this.pieces, piece]);
    return piece;
  }

  update(
    id: string,
    patch: Partial<Pick<BoardPiece, 'title' | 'text'>> & { format?: TableFormat | null; comment?: PieceComment | null },
  ): void {
    const { format, comment, ...rest } = patch;
    this.set(
      this.pieces.map((p) => {
        if (p.id !== id) {
          return p;
        }
        const next: BoardPiece = { ...p, ...rest };
        // «Resaltar» vive en la selección de una pieza tabla.
        if (format !== undefined && p.kind === 'table' && p.selection) {
          next.selection = { ...p.selection, format: sanitizeTableFormat(format) };
        }
        // Comentario (13-7): solo los campos con texto; vacío = sin comentario.
        if (comment !== undefined && p.kind !== 'note') {
          const clean = cleanComment(comment);
          if (clean) {
            next.comment = clean;
          } else {
            delete next.comment;
          }
        }
        return next;
      }),
    );
  }

  /** Positions/sizes from the canvas (only what changed is sent). */
  setLayout(layout: { id: string; x: number; y: number; w: number; h: number }[]): void {
    const byId = new Map(layout.map((l) => [l.id, l]));
    let changed = false;
    const next = this.pieces.map((p) => {
      const l = byId.get(p.id);
      if (!l || (l.x === p.x && l.y === p.y && l.w === p.w && l.h === p.h)) {
        return p;
      }
      changed = true;
      return { ...p, x: l.x, y: l.y, w: l.w, h: l.h };
    });
    if (changed) {
      this.set(next);
    }
  }

  remove(id: string): void {
    this.set(this.pieces.filter((p) => p.id !== id));
  }

  /**
   * "Subir"/"Bajar" (narrow screens, one column): swaps the piece with its
   * neighbour in reading order by exchanging their positions.
   */
  move(id: string, direction: -1 | 1): void {
    const order = readingOrder(this.pieces);
    const i = order.findIndex((p) => p.id === id);
    const j = i + direction;
    if (i < 0 || j < 0 || j >= order.length) {
      return;
    }
    const a = order[i];
    const b = order[j];
    this.set(
      this.pieces.map((p) =>
        p.id === a.id ? { ...p, x: b.x, y: b.y } : p.id === b.id ? { ...p, x: a.x, y: a.y } : p,
      ),
    );
  }

  /** Re-save (e.g. the "Es dinero" marks changed). */
  persist(): void {
    if (!this.profile) {
      return;
    }
    const saved: SavedBoard = {
      session: this.session.token,
      fileKey: fileKeyOf(this.profile),
      profile: this.profile,
      money: getMoneyColumns(),
      pieces: this.pieces,
    };
    try {
      localStorage.setItem(this.key, JSON.stringify(saved));
    } catch {
      // Storage blocked or full: the board lives in memory for this tab.
    }
  }

  private set(pieces: BoardPiece[]): void {
    this.pieces$.next(pieces);
    this.persist();
  }
}
