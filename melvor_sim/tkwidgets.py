"""Reusable widgets and theming (ttkbootstrap): sortable table, filterable combobox,
scrollable frame, KPI card, and the custom styles that follow the active theme."""
from __future__ import annotations

import tkinter as tk
import tkinter.font as tkfont
import weakref
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Tuple

import ttkbootstrap as ttk

DEFAULT_THEME = "tokyo-night-dark"
FONT_FAMILY = "Segoe UI"
BASE_SIZE = 10
CELL_PAD = "   "   # pseudo cell padding for Treeview values
NAV_STYLE = "Nav.Ghost.Toolbutton"

# Every live Table, so row stripes and tag colours can be re-applied when the theme changes.
_TABLES: "weakref.WeakSet[Table]" = weakref.WeakSet()


# ------------------------------------------------------------------ theme
def _rgb(c: str) -> Tuple[int, int, int]:
    c = c.lstrip("#")
    return int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)


def blend(a: str, b: str, t: float) -> str:
    """Colour t of the way from a to b (hex strings)."""
    ra, ga, ba = _rgb(a)
    rb, gb, bb = _rgb(b)
    return "#{:02x}{:02x}{:02x}".format(round(ra + (rb - ra) * t), round(ga + (gb - ga) * t), round(ba + (bb - ba) * t))


class Palette:
    """Colours derived from the active ttkbootstrap theme."""

    def __init__(self, style: ttk.Style):
        c = style.colors
        self.bg, self.fg = c.bg, c.fg
        self.primary, self.success, self.danger, self.warning = c.primary, c.success, c.danger, c.warning
        self.border = c.border
        self.muted = blend(c.fg, c.bg, 0.45)
        self.card = blend(c.bg, c.fg, 0.06)
        self.stripe = blend(c.bg, c.fg, 0.05)
        self.heading = blend(c.bg, c.fg, 0.08)


PALETTE: Optional[Palette] = None


def theme_families(style: ttk.Style) -> List[str]:
    """Theme families that have both a -light and a -dark variant."""
    names = set(style.theme_names())
    fams = {n.rsplit("-", 1)[0] for n in names if n.endswith(("-light", "-dark"))}
    return sorted(f for f in fams if f"{f}-light" in names and f"{f}-dark" in names)


def apply_theme_styles(style: ttk.Style) -> None:
    """(Re)build fonts and custom styles from the active theme. Registered with
    style.on_theme_change, so it runs at start-up and after every theme switch."""
    global PALETTE
    p = PALETTE = Palette(style)
    for name in ("TkDefaultFont", "TkTextFont", "TkMenuFont", "TkHeadingFont"):
        try:
            tkfont.nametofont(name).configure(family=FONT_FAMILY, size=BASE_SIZE)
        except tk.TclError:
            pass
    f = (FONT_FAMILY, BASE_SIZE)
    style.configure("Treeview", rowheight=30, font=f, borderwidth=0)
    style.configure("Treeview.Heading", font=(FONT_FAMILY, BASE_SIZE, "bold"), padding=(8, 6))
    style.configure("TNotebook.Tab", padding=(16, 8), font=(FONT_FAMILY, BASE_SIZE))
    style.configure("Muted.TLabel", foreground=p.muted)
    style.configure("Title.TLabel", font=(FONT_FAMILY, 16, "bold"))
    style.configure("Section.TLabel", font=(FONT_FAMILY, 12, "bold"), foreground=p.fg)
    style.configure("Hint.TLabel", foreground=p.muted, font=(FONT_FAMILY, 9))
    style.configure("Danger.TLabel", foreground=p.danger)
    style.configure("Card.TFrame", background=p.card)
    style.configure("Ghost.Toolbutton", anchor="w", padding=(14, 7))   # sidebar nav
    style.configure("CardValue.TLabel", background=p.card, foreground=p.fg, font=(FONT_FAMILY, 17, "bold"))
    style.configure("CardCaption.TLabel", background=p.card, foreground=p.muted, font=(FONT_FAMILY, 9))
    for t in list(_TABLES):
        try:
            alive = bool(t.winfo_exists())
        except tk.TclError:           # its whole application was destroyed
            alive = False
        if alive:
            t.apply_theme()
        else:                         # tables of a closed window linger until garbage-collected
            _TABLES.discard(t)


# ------------------------------------------------------------------ formatting
def fmt(x, d: int = 2) -> str:
    if x is None or x == "":
        return "-"
    if isinstance(x, str):
        return x
    try:
        if abs(x) >= 1e15:
            return "inf" if x > 0 else "-inf"
        return f"{x:,.{d}f}"
    except (TypeError, ValueError):
        return str(x)


def dur(s: float) -> str:
    s = s or 0
    if s < 60:
        return f"{s:.2f}s"
    h, rem = divmod(int(round(s)), 3600)
    m, sec = divmod(rem, 60)
    return f"{h}h {m:02d}m {sec:02d}s" if h else f"{m}m {sec:02d}s"


# ------------------------------------------------------------------ widgets
class Table(ttk.Frame):
    """Treeview table. columns: (key, heading, width, anchor 'w'|'e'). Rows: dicts with an 'iid' key.

    Values are kept in Python (self.rows) so callers never parse Tk strings.
    Clicking a heading sorts by that column (arrow shows the direction). Rows are striped.
    """

    def __init__(self, master, columns: Sequence[Tuple[str, str, int, str]], height: int = 12,
                 on_double: Optional[Callable[[str], None]] = None, on_select: Optional[Callable[[str], None]] = None,
                 tree: bool = False, tree_heading: str = "", tree_width: int = 260):
        super().__init__(master)
        self.columns = list(columns)
        self.headings = {key: head for key, head, *_ in self.columns}
        self.rows: Dict[str, dict] = {}
        self._sort: Tuple[Optional[str], bool] = (None, False)
        self.is_tree = tree
        show = "tree headings" if tree else "headings"
        self.tv = ttk.Treeview(self, columns=[c[0] for c in self.columns], show=show, height=height,
                               selectmode="browse")
        if tree:
            self.tv.heading("#0", text=tree_heading, anchor="w")
            self.tv.column("#0", width=tree_width, stretch=True)
        for key, head, width, anchor in self.columns:
            self.tv.heading(key, text=self._head(key), anchor=anchor if anchor in ("w", "e") else "center",
                            command=lambda k=key: self.sort_by(k))
            self.tv.column(key, width=width, anchor=anchor, stretch=anchor == "w")
        ys = ttk.Scrollbar(self, orient="vertical", command=self.tv.yview, bootstyle="round")
        xs = ttk.Scrollbar(self, orient="horizontal", command=self.tv.xview, bootstyle="round")
        self.tv.configure(yscrollcommand=ys.set, xscrollcommand=xs.set)
        self.tv.grid(row=0, column=0, sticky="nsew")
        ys.grid(row=0, column=1, sticky="ns")
        xs.grid(row=1, column=0, sticky="ew")
        self.rowconfigure(0, weight=1)
        self.columnconfigure(0, weight=1)
        _TABLES.add(self)
        self.apply_theme()
        if on_double:
            self.tv.bind("<Double-1>", lambda e: self._fire(on_double, e))
            self.tv.bind("<Return>", lambda e: self._fire(on_double, None))
        if on_select:
            self.tv.bind("<<TreeviewSelect>>", lambda e: self._fire(on_select, None))

    def apply_theme(self) -> None:
        p = PALETTE
        if p is None:
            return
        self.tv.tag_configure("odd", background=p.stripe)
        self.tv.tag_configure("locked", foreground=p.muted)
        self.tv.tag_configure("bad", foreground=p.danger)
        self.tv.tag_configure("good", foreground=p.success)
        self.tv.tag_configure("bold", font=(FONT_FAMILY, BASE_SIZE, "bold"))

    def _fire(self, cb, event):
        iid = self.tv.identify_row(event.y) if event is not None else self.selected()
        if iid:
            cb(iid)

    def _vals(self, row: dict) -> List[str]:
        """Cell strings, padded on the aligned side: ttk.Treeview has no cell padding, so
        a right-aligned number would otherwise touch the next left-aligned column."""
        out = []
        for key, _, _, anchor in self.columns:
            v = row.get(key, "")
            s = v if isinstance(v, str) else fmt(v, row.get("_digits", 2))
            out.append(f"{s}{CELL_PAD}" if anchor == "e" else f"{CELL_PAD}{s}" if anchor == "w" else s)
        return out

    def set_rows(self, rows: Iterable[dict], keep_sort: bool = True) -> None:
        sel = self.selected()
        self.tv.delete(*self.tv.get_children())
        self.rows = {}
        rows = list(rows)
        if keep_sort and self._sort[0]:
            rows = self._sorted(rows, *self._sort)
        for i, r in enumerate(rows):
            iid = str(r["iid"])
            self.rows[iid] = r
            tags = tuple(r.get("_tags", ())) + (("odd",) if i % 2 else ())
            self.tv.insert("", "end", iid=iid, values=self._vals(r), tags=tags)
        if sel and sel in self.rows:
            self.tv.selection_set(sel)

    def insert_tree(self, parent: str, row: dict, text: str = "", open_: bool = True) -> str:
        iid = str(row["iid"])
        self.rows[iid] = row
        self.tv.insert(parent, "end", iid=iid, text=text, values=self._vals(row), open=open_,
                       tags=tuple(row.get("_tags", ())))
        return iid

    def clear(self) -> None:
        self.tv.delete(*self.tv.get_children())
        self.rows = {}

    @staticmethod
    def _key(v):
        if isinstance(v, bool):
            v = int(v)
        if isinstance(v, (int, float)):
            return (0, v, "")
        if v in (None, "", "-"):
            return (1, 0, "")
        text = str(v).strip()
        try:   # numbers already formatted as text ("1,234.50", "45%") sort as numbers
            return (0, float(text.replace(",", "").removesuffix("%")), "")
        except ValueError:
            return (2, 0, text.lower())

    def _sorted(self, rows: List[dict], key: str, rev: bool) -> List[dict]:
        """Sorted by `key`; empty cells stay at the bottom in both directions."""
        keyed = [(self._key(r.get(key)), r) for r in rows]
        full = sorted((kr for kr in keyed if kr[0][0] != 1), key=lambda kr: kr[0], reverse=rev)
        return [r for _, r in full] + [r for k, r in keyed if k[0] == 1]

    def sort_by(self, key: str) -> None:
        if self._sort[0] == key:
            rev = not self._sort[1]
        else:   # first click: numbers largest first, text A-Z
            first = next((self._key(r.get(key)) for r in self.rows.values() if self._key(r.get(key))[0] != 1), None)
            rev = first is not None and first[0] == 0
        self._sort = (key, rev)
        for k in self.headings:
            self.tv.heading(k, text=self._head(k))
        if self.is_tree:
            self._sort_children("")
        else:
            self.set_rows(list(self.rows.values()))

    def _sort_children(self, parent: str) -> None:
        """Tree tables: sort the rows under each parent, keeping the hierarchy."""
        key, rev = self._sort
        rows = [self.rows.get(i, {"iid": i}) for i in self.tv.get_children(parent)]
        kids = [str(r["iid"]) for r in self._sorted(rows, key, rev)]
        for pos, iid in enumerate(kids):
            self.tv.move(iid, parent, pos)
            self._sort_children(iid)

    def _head(self, key: str) -> str:
        """Heading text with the sort arrow; headings get padding via the Treeview.Heading style."""
        arrow = ("▼ " if self._sort[1] else "▲ ") if self._sort[0] == key else ""
        return arrow + self.headings[key]

    def selected(self) -> Optional[str]:
        sel = self.tv.selection()
        return sel[0] if sel else None


class SearchCombo(ttk.Combobox):
    """Combobox over (id, label) pairs; typing filters the list. .value -> id."""

    def __init__(self, master, choices: Sequence[Tuple[str, str]] = (), width: int = 34, **kw):
        super().__init__(master, width=width, **kw)
        self.set_choices(choices)
        self.bind("<KeyRelease>", self._filter)

    def set_choices(self, choices: Sequence[Tuple[str, str]]) -> None:
        self._choices = list(choices)
        self._by_label = {lab: cid for cid, lab in self._choices}
        self["values"] = [lab for _, lab in self._choices]

    def _filter(self, event) -> None:
        if event.keysym in ("Up", "Down", "Return", "Escape", "Tab"):
            return
        text = self.get().lower()
        self["values"] = [lab for _, lab in self._choices if text in lab.lower()] if text else \
            [lab for _, lab in self._choices]

    @property
    def value(self) -> Optional[str]:
        return self._by_label.get(self.get())

    def select_id(self, cid: Optional[str]) -> None:
        for i, lab in self._choices:
            if i == cid:
                self.set(lab)
                return
        self.set("")


class ScrollFrame(ttk.Frame):
    """Vertically scrollable container; put widgets in .body."""

    def __init__(self, master, **kw):
        super().__init__(master, **kw)
        self.canvas = ttk.Canvas(self, highlightthickness=0, borderwidth=0)
        self.vs = ttk.Scrollbar(self, orient="vertical", command=self.canvas.yview, bootstyle="round")
        self.body = ttk.Frame(self.canvas, padding=(4, 4, 16, 4))
        self.body.bind("<Configure>", lambda e: self.canvas.configure(scrollregion=self.canvas.bbox("all")))
        self._win = self.canvas.create_window((0, 0), window=self.body, anchor="nw")
        self.canvas.bind("<Configure>", lambda e: self.canvas.itemconfigure(self._win, width=e.width))
        self.canvas.configure(yscrollcommand=self.vs.set)
        self.canvas.grid(row=0, column=0, sticky="nsew")
        self.vs.grid(row=0, column=1, sticky="ns")
        self.rowconfigure(0, weight=1)
        self.columnconfigure(0, weight=1)
        self.canvas.bind("<Enter>", lambda e: self.canvas.bind_all("<MouseWheel>", self._wheel))
        self.canvas.bind("<Leave>", lambda e: self.canvas.unbind_all("<MouseWheel>"))

    def _wheel(self, event) -> None:
        self.canvas.yview_scroll(int(-event.delta / 120) or (-1 if event.delta > 0 else 1), "units")

    def clear(self) -> None:
        for w in self.body.winfo_children():
            w.destroy()
        self.canvas.yview_moveto(0)


class KPI(ttk.Frame):
    """Card with a large value and a small caption."""

    def __init__(self, master, label: str):
        super().__init__(master, padding=(16, 10, 24, 12), style="Card.TFrame")
        self.var = tk.StringVar(value="-")
        ttk.Label(self, text=label.upper(), style="CardCaption.TLabel").pack(anchor="w")
        ttk.Label(self, textvariable=self.var, style="CardValue.TLabel").pack(anchor="w", pady=(2, 0))

    def set(self, text: str) -> None:
        self.var.set(text)


def section(parent, title: str, hint: str = "") -> ttk.Frame:
    """Heading + rule + body frame; returns the body. Replaces boxed LabelFrames."""
    wrap = ttk.Frame(parent)
    wrap.pack(fill="x", pady=(0, 18))
    head = ttk.Frame(wrap)
    head.pack(fill="x")
    ttk.Label(head, text=title, style="Section.TLabel").pack(side="left")
    if hint:
        ttk.Label(head, text=hint, style="Hint.TLabel").pack(side="left", padx=(10, 0), pady=(3, 0))
    ttk.Separator(wrap).pack(fill="x", pady=(6, 10))
    body = ttk.Frame(wrap)
    body.pack(fill="x")
    return body
