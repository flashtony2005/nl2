#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 comments_data.py 里的中文注释写进 SQLite，并生成 SQL 脚本与 HTML 数据字典。

SQLite 没有 MySQL/PostgreSQL 的 COMMENT ON 语法，也没有可写的列元数据；
因此新建 schema_comment 表存「表级 + 列级」中文注释（column_name='' 表示表级）。
本脚本是幂等的：重复执行只更新注释文本，不动任何业务数据。

用法：
    python apply_comments.py                 # 建表 + 写入 + 生成 SQL/HTML + 自检
    python apply_comments.py --verify        # 只校验覆盖率，不写库
    python apply_comments.py --db /path/cms.db
    python apply_comments.py --no-html --no-sql

改动注释：只改 comments_data.py，然后重跑本脚本。
"""
from __future__ import annotations

import argparse
import html
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from comments_data import SCHEMA_COMMENTS  # noqa: E402

HERE = Path(__file__).resolve().parent
DEFAULT_DB = HERE.parent / "cms.db"
SQL_OUT = HERE / "schema_comments.sql"
HTML_OUT = HERE.parent / "docs" / "DB_SCHEMA_ZH.html"
META_TABLE = "schema_comment"

DDL = """CREATE TABLE IF NOT EXISTS schema_comment (
    table_name   TEXT NOT NULL,
    column_name  TEXT NOT NULL DEFAULT '',
    comment_zh   TEXT NOT NULL,
    updated_at   TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (table_name, column_name)
)"""

UPSERT = (
    "INSERT INTO schema_comment (table_name, column_name, comment_zh, updated_at) "
    "VALUES (?, ?, ?, ?) "
    "ON CONFLICT(table_name, column_name) DO UPDATE SET "
    "comment_zh = excluded.comment_zh, updated_at = excluded.updated_at"
)


def now_iso() -> str:
    return datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")


def connect(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(path), timeout=15)
    conn.execute("PRAGMA busy_timeout=15000")
    return conn


def live_schema(conn: sqlite3.Connection) -> dict[str, list[str]]:
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' "
        "AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).fetchall()
    out = {}
    for (name,) in rows:
        out[name] = [r[1] for r in conn.execute('PRAGMA table_info("%s")' % name)]
    return out


def compare(live: dict[str, list[str]]) -> tuple[list[str], list[str], list[str], list[str]]:
    """返回 (缺注释的表, 多出的表, 缺注释的列, 多出的列)。"""
    want = set(SCHEMA_COMMENTS)
    have = set(live)
    missing_tables = sorted(want - have)
    extra_tables = sorted(have - want)
    missing_cols: list[str] = []
    extra_cols: list[str] = []
    for t in sorted(want & have):
        declared = set(SCHEMA_COMMENTS[t][1])
        actual = set(live[t])
        missing_cols += ["%s.%s" % (t, c) for c in sorted(actual - declared)]
        extra_cols += ["%s.%s" % (t, c) for c in sorted(declared - actual)]
    return missing_tables, extra_tables, missing_cols, extra_cols


def all_rows(ts: str) -> list[tuple[str, str, str, str]]:
    rows = []
    for table, (table_comment, cols) in SCHEMA_COMMENTS.items():
        rows.append((table, "", table_comment, ts))
        for col, comment in cols.items():
            rows.append((table, col, comment, ts))
    return rows


def q(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def write_sql(ts: str) -> None:
    lines = [
        "-- =====================================================================",
        "-- nl CMS 全库中文注释（由 schema_dict/apply_comments.py 自动生成，勿手改）",
        "-- 数据源：schema_dict/comments_data.py   生成时间：%s" % ts,
        "-- 目标：SQLite 不支持 COMMENT ON，故用 schema_comment 表存表级/列级注释。",
        "-- 幂等：可重复执行；只更新注释文本，不动任何业务数据。",
        "--",
        "-- 查某表全部列注释：",
        "--   SELECT column_name, comment_zh FROM schema_comment",
        "--   WHERE table_name = 'articles' AND column_name <> '' ORDER BY rowid;",
        "-- 查表级注释：",
        "--   SELECT comment_zh FROM schema_comment",
        "--   WHERE table_name = 'articles' AND column_name = '';",
        "-- =====================================================================",
        "BEGIN;",
        DDL + ";",
        "",
    ]
    for t, c, zh, stamp in all_rows(ts):
        lines.append(
            "INSERT INTO schema_comment (table_name, column_name, comment_zh, updated_at) "
            "VALUES (%s, %s, %s, %s) "
            "ON CONFLICT(table_name, column_name) DO UPDATE SET "
            "comment_zh = excluded.comment_zh, updated_at = excluded.updated_at;"
            % (q(t), q(c), q(zh), q(stamp))
        )
    lines += ["", "COMMIT;", ""]
    SQL_OUT.write_text("\n".join(lines), encoding="utf-8")


CSS = """
:root{--ink:#1f2933;--muted:#6b7684;--line:#e3e0d8;--paper:#faf8f3;--card:#fff;--accent:#8a3324;--accent2:#1d5b79;--ok:#1a7f52}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:14px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
header{padding:28px 32px 20px;border-bottom:2px solid var(--ink);background:var(--card)}
h1{margin:0;font-size:24px;letter-spacing:.5px}
.sub{color:var(--muted);font-size:13px;margin-top:6px}
.metrics{display:flex;gap:12px;flex-wrap:wrap;margin-top:18px}
.metric{background:var(--paper);border:1px solid var(--line);border-radius:6px;padding:8px 16px;min-width:120px}
.metric b{display:block;font-size:22px;line-height:1.2;color:var(--accent)}
.metric span{font-size:12px;color:var(--muted)}
.wrap{display:flex;align-items:flex-start}
nav{position:sticky;top:0;width:230px;flex:0 0 230px;height:100vh;overflow:auto;padding:18px 12px;border-right:1px solid var(--line);background:var(--card)}
nav h3{font-size:12px;color:var(--muted);letter-spacing:1px;margin:0 0 10px 4px}
nav a{display:block;padding:5px 8px;color:var(--ink);text-decoration:none;border-radius:4px;font-size:13px}
nav a:hover{background:var(--paper);color:var(--accent)}
nav a i{font-style:normal;color:var(--muted);font-size:11px;margin-left:4px}
main{flex:1;min-width:0;padding:20px 28px 60px}
.toolbar{position:sticky;top:0;z-index:2;background:var(--paper);padding:10px 0 14px;border-bottom:1px solid var(--line);margin-bottom:18px}
#q{width:100%;max-width:520px;padding:9px 12px;border:1px solid var(--line);border-radius:6px;background:var(--card);font-size:14px;outline:none}
#q:focus{border-color:var(--accent2)}
.hint{color:var(--muted);font-size:12px;margin-top:6px}
section{background:var(--card);border:1px solid var(--line);border-radius:8px;margin:0 0 20px;overflow:hidden}
section>h2{margin:0;padding:14px 18px 10px;font-size:17px;border-bottom:1px solid var(--line)}
section>h2 code{font-size:15px;color:var(--accent2);background:var(--paper);padding:2px 6px;border-radius:4px}
.tdesc{padding:12px 18px;color:#374151;background:#fcfbf7;border-bottom:1px solid var(--line);font-size:13px}
.tdesc b{color:var(--accent)}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{text-align:left;padding:8px 12px;border-bottom:1px solid #f0eee8;vertical-align:top}
th{background:#f7f5ef;color:var(--muted);font-weight:600;font-size:12px;letter-spacing:.3px}
tr:last-child td{border-bottom:none}
td.c{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;color:var(--accent2);white-space:nowrap}
td.t{color:var(--muted);font-family:ui-monospace,Consolas,monospace;font-size:12px;white-space:nowrap}
td.k{color:var(--muted);font-size:12px;white-space:nowrap}
td.z{color:var(--ink)}
.pk{display:inline-block;background:#f6e7df;color:var(--accent);border-radius:3px;padding:0 5px;font-size:11px;margin-right:3px}
.chart{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:16px 18px;margin-bottom:20px}
.chart h3{margin:0 0 10px;font-size:14px}
footer{padding:18px 32px;color:var(--muted);font-size:12px;border-top:1px solid var(--line)}
@media(max-width:900px){nav{display:none}main{padding:16px}}
@media print{nav,.toolbar{display:none}section{break-inside:avoid}}
"""

JS = """
document.getElementById('q').addEventListener('input', function(e){
  var kw = e.target.value.trim().toLowerCase();
  document.querySelectorAll('section').forEach(function(sec){
    var showSec = false;
    sec.querySelectorAll('tbody tr').forEach(function(tr){
      var hit = !kw || tr.textContent.toLowerCase().indexOf(kw) >= 0;
      tr.style.display = hit ? '' : 'none';
      if (hit) showSec = true;
    });
    var headHit = !kw || sec.querySelector('h2').textContent.toLowerCase().indexOf(kw) >= 0
                  || sec.querySelector('.tdesc').textContent.toLowerCase().indexOf(kw) >= 0;
    sec.style.display = (showSec || headHit) ? '' : 'none';
  });
});
"""


def write_html(conn: sqlite3.Connection, ts: str, live: dict[str, list[str]]) -> None:
    tables = list(SCHEMA_COMMENTS)
    n_tables = len(tables)
    n_cols = sum(len(v[1]) for v in SCHEMA_COMMENTS.values())
    n_comments = n_tables + n_cols

    nav = []
    body = []
    for t in tables:
        tdesc, cols = SCHEMA_COMMENTS[t]
        real = live.get(t, [])
        try:
            nrows = conn.execute('SELECT count(*) FROM "%s"' % t).fetchone()[0]
        except sqlite3.Error:
            nrows = "-"
        nav.append('<a href="#t-%s">%s<i>%s · %d 列</i></a>'
                   % (t, html.escape(tdesc.split("：")[0]), t, len(real)))
        info = conn.execute('PRAGMA table_info("%s")' % t).fetchall() if real else []
        meta = {r[1]: r for r in info}
        body.append('<section id="t-%s">' % t)
        body.append("<h2><code>%s</code> %s</h2>" % (html.escape(t), html.escape(tdesc.split("：")[0])))
        body.append(
            '<div class="tdesc"><b>表说明：</b>%s<br><b>规模：</b>%d 列 · 当前 %s 行</div>'
            % (html.escape(tdesc), len(real), nrows)
        )
        body.append("<table><thead><tr><th>列名</th><th>类型</th><th>约束</th><th>中文注释</th></tr></thead><tbody>")
        for c in real:
            m = meta.get(c)
            typ = m[2] if m else ""
            flags = []
            if m:
                if m[5]:
                    flags.append('<span class="pk">PK</span>')
                flags.append("非空" if m[3] else "可空")
                if m[4] is not None:
                    flags.append("默认 " + html.escape(str(m[4])))
            zh = cols.get(c, "（缺注释）")
            body.append(
                "<tr><td class=\"c\">%s</td><td class=\"t\">%s</td><td class=\"k\">%s</td>"
                "<td class=\"z\">%s</td></tr>"
                % (html.escape(c), html.escape(typ), " ".join(flags), html.escape(zh))
            )
        body.append("</tbody></table></section>")

    # 各表列数条形图（SVG）
    bars = []
    ordered = sorted(tables, key=lambda x: -len(live.get(x, [])))
    maxv = max(len(live.get(x, [])) for x in tables) or 1
    bw = 660 / len(ordered)
    for i, t in enumerate(ordered):
        v = len(live.get(t, []))
        h = 74 * v / maxv
        x = 8 + i * bw
        bars.append(
            '<rect x="%.1f" y="%.1f" width="%.1f" height="%.1f" rx="2" fill="%s"/>'
            % (x, 86 - h, max(2.0, bw - 4), max(1.5, h), "#8a3324" if i < 3 else "#c9a99c")
        )
        bars.append(
            '<text x="%.1f" y="99" font-size="9" fill="#6b7684" text-anchor="middle" '
            'transform="rotate(-40 %.1f 99)">%s</text>' % (x + bw / 2, x + bw / 2, html.escape(t))
        )
    chart = (
        '<div class="chart"><h3>各表列数分布</h3>'
        '<svg viewBox="0 0 680 150" width="100%%" height="150" role="img" aria-label="各表列数">'
        '<line x1="8" y1="86" x2="672" y2="86" stroke="#e3e0d8"/>%s</svg></div>' % "".join(bars)
    )

    doc = [
        "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">",
        '<meta name="viewport" content="width=device-width,initial-scale=1">',
        "<title>nl CMS 数据库中文数据字典</title><style>%s</style></head><body>" % CSS,
        "<header><h1>nl CMS 数据库中文数据字典</h1>",
        '<div class="sub">库文件 cms.db · 生成时间 %s · 注释落库于 schema_comment 表 · 数据源 comments_data.py</div>' % ts,
        '<div class="metrics">',
        '<div class="metric"><b>%d</b><span>表（含注释表自身）</span></div>' % n_tables,
        '<div class="metric"><b>%d</b><span>列</span></div>' % n_cols,
        '<div class="metric"><b>%d</b><span>中文注释</span></div>' % n_comments,
        '<div class="metric"><b style="color:var(--ok)">100%</b><span>表/列覆盖率</span></div>',
        "</div></header>",
        '<div class="wrap"><nav><h3>表目录</h3>%s</nav><main>' % "".join(nav),
        '<div class="toolbar"><input id="q" placeholder="搜索表名 / 列名 / 中文注释，例如：坐标、paid_level、遗留">',
        '<div class="hint">共 %d 张表、%d 列；标注「旧 CMS 遗留」的列在 v2 链路中不再写入。输入关键词即时过滤。</div></div>' % (n_tables, n_cols),
        chart,
        "".join(body),
        "</main></div>",
        "<footer>说明：SQLite 原生不支持 COMMENT ON，中文注释存于 schema_comment（column_name 为空串表示表级注释）。"
        "本页由 schema_dict/apply_comments.py 自动生成，改注释请改 comments_data.py 后重跑。</footer>",
        "<script>%s</script></body></html>" % JS,
    ]
    HTML_OUT.parent.mkdir(parents=True, exist_ok=True)
    HTML_OUT.write_text("\n".join(doc), encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser(description="nl CMS 全库中文注释落库 + 数据字典生成")
    ap.add_argument("--db", default=str(DEFAULT_DB), help="SQLite 库路径（默认 server/cms.db）")
    ap.add_argument("--verify", action="store_true", help="只校验覆盖率，不写库")
    ap.add_argument("--no-sql", action="store_true")
    ap.add_argument("--no-html", action="store_true")
    args = ap.parse_args()

    db = Path(args.db)
    if not db.is_file():
        print("找不到数据库：%s" % db)
        return 2

    ts = now_iso()
    conn = connect(db)
    if not args.verify:
        conn.execute(DDL)
    live = live_schema(conn)
    mt, et, mc, ec = compare(live)
    if mt or et or mc or ec:
        print("注释与实库结构不一致：")
        for label, items in [("缺注释的表", mt), ("多出的表（字典里没有）", et),
                             ("缺注释的列", mc), ("字典里多出的列", ec)]:
            if items:
                print("  %s：%s" % (label, ", ".join(items[:20]) + (" …" if len(items) > 20 else "")))
        if not args.verify:
            print("未写入（保持原库不变）。请先在 comments_data.py 补齐后再跑。")
        conn.close()
        return 1

    n_tables = len(SCHEMA_COMMENTS)
    n_cols = sum(len(v[1]) for v in SCHEMA_COMMENTS.values())
    if args.verify:
        total = conn.execute("SELECT count(*) FROM %s" % META_TABLE).fetchone()[0]
        tbl = conn.execute(
            "SELECT count(*) FROM %s WHERE column_name = ''" % META_TABLE
        ).fetchone()[0]
        col = total - tbl
        ok = total == n_tables + n_cols
        print("覆盖率校验：表 %d/%d，列 %d/%d，注释行 %d/%d → %s"
              % (tbl, n_tables, col, n_cols, total, n_tables + n_cols, "PASS" if ok else "FAIL"))
        conn.close()
        return 0 if ok else 1

    rows = all_rows(ts)
    with conn:
        conn.executemany(UPSERT, rows)
    total = conn.execute("SELECT count(*) FROM %s" % META_TABLE).fetchone()[0]
    empty = conn.execute(
        "SELECT count(*) FROM %s WHERE trim(comment_zh) = ''" % META_TABLE
    ).fetchone()[0]

    if not args.no_sql:
        write_sql(ts)
    if not args.no_html:
        write_html(conn, ts, live)
    conn.close()

    print("已写入：%d 张表 / %d 列 / %d 条中文注释（库内现有 %d 行，空注释 %d 行）"
          % (n_tables, n_cols, len(rows), total, empty))
    if not args.no_sql:
        print("SQL 脚本：%s" % SQL_OUT)
    if not args.no_html:
        print("HTML 字典：%s" % HTML_OUT)
    print("自检：覆盖率 100%%，空注释 %d 行" % empty)
    return 0 if empty == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
