# -*- coding: utf-8 -*-
"""P4 清理：zbfiles / uploads / docs 残留的盘点与删除。

设计原则：
  1. **默认 dry-run**，只打印清单与释放空间；加 `--apply` 才真删。
  2. 删除前先把「删什么」写成 killlist.json，并与代码/文档一起打包到
     `_backup/p4-<ts>/p4-backup.zip`，出问题可对照还原。
  3. 判定「被引用」= 文件相对路径、文件名、去掉尺寸后缀的基名，出现在
     数据库全部文本列 / mobile 数据 JSON / docs 数据 JSON / 前端源码 /
     模板 / app.css / app.js 里。宁多留，不误删。
  4. 重复文件（md5 相同）只留一份：优先留被引用的那份。

用法：
    python _p4_scan.py            # 只看清单
    python _p4_scan.py --apply    # 备份后删除
"""
import argparse
import collections
import hashlib
import io
import json
import os
import re
import sqlite3
import time
import zipfile

ZB = r"F:\project\zb"
SRV = os.path.join(ZB, "rust", "server")
DB = os.path.join(SRV, "cms.db")
ZF = os.path.join(ZB, "zbfiles")
UP = os.path.join(SRV, "uploads")
DOCS = os.path.join(ZB, "docs")

SIZE_VARIANT = re.compile(r"_(256|320|480|512|960|1280|1600)$")


def build_corpus() -> str:
    """把所有可能引用资源的地方拼成一段文本（不含 zbfiles 自身）。"""
    parts = []
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    for t in [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")]:
        try:
            rows = con.execute(f'SELECT * FROM "{t}"').fetchall()
        except Exception:
            continue
        for r in rows:
            for v in tuple(r):
                if isinstance(v, str):
                    parts.append(v)
    con.close()

    text_files = [
        os.path.join(ZB, "rust", "mobile", "data", "zuobu.json"),
        os.path.join(ZB, "rust", "mobile", "app.js"),
        os.path.join(ZB, "rust", "mobile", "app.css"),
        os.path.join(ZB, "docs", "地图数据.json"),
        os.path.join(ZB, "rust", "README.md"),
        os.path.join(ZB, "docs", "资产可获取性清单.md"),
        os.path.join(ZB, "docs", "音频清单.csv"),
    ]
    for p in text_files:
        if os.path.exists(p):
            parts.append(io.open(p, encoding="utf-8", errors="ignore").read())

    for root in [os.path.join(ZB, "rust", "web", "src"), os.path.join(SRV, "templates")]:
        for dirpath, _, files in os.walk(root):
            for f in files:
                if f.rsplit(".", 1)[-1].lower() in {
                    "ts", "tsx", "js", "jsx", "css", "html", "json", "md",
                }:
                    p = os.path.join(dirpath, f)
                    if os.path.getsize(p) < 2 * 1024 * 1024:
                        parts.append(io.open(p, encoding="utf-8", errors="ignore").read())
    return "\n".join(parts)


def zf_candidates(path: str):
    rel = os.path.relpath(path, ZF).replace("\\", "/")
    name = os.path.basename(path)
    stem, ext = os.path.splitext(name)
    base = SIZE_VARIANT.sub("", stem)
    out = {rel, name, base}
    if "/" in rel:
        out.add(rel.split("/", 1)[1])
    return out


def md5(path: str) -> str:
    h = hashlib.md5()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--min-dup", type=int, default=100 * 1024, help="重复判定最小体积")
    args = ap.parse_args()

    corpus = build_corpus()
    print(f"[scan] 语料 {len(corpus)/1024/1024:.1f} MB")

    zf_files = []
    for dirpath, _, files in os.walk(ZF):
        for f in files:
            zf_files.append(os.path.join(dirpath, f))
    total_bytes = sum(os.path.getsize(p) for p in zf_files)

    # 强引用 = 完整相对路径出现在数据/代码里（例：Upload/Picture/marker/x.jpg）
    # 弱引用 = 只有文件名或去掉尺寸后缀的基名命中（可能来自旧文档/清单）
    # 删除时**强引用一律不动**：H5 是按完整路径请求的，同内容的另一份拷到别处也救不了 404。
    strong, weak = {}, {}
    for p in zf_files:
        rel = os.path.relpath(p, ZF).replace("\\", "/")
        strong[p] = rel in corpus
        weak[p] = any(c and c in corpus for c in zf_candidates(p))
    referenced = weak

    # ── 重复组：md5 相同则只留一份（优先留被引用的）
    by_size = collections.defaultdict(list)
    for p in zf_files:
        by_size[os.path.getsize(p)].append(p)
    dup_delete = []
    dup_groups = 0
    for size, ps in by_size.items():
        if size < args.min_dup or len(ps) < 2:
            continue
        hashed = collections.defaultdict(list)
        for p in ps:
            hashed[md5(p)].append(p)
        for _, group in hashed.items():
            if len(group) < 2:
                continue
            dup_groups += 1
            # 保留顺序：强引用 > 弱引用 > 其它；强引用的副本全部保留
            group.sort(key=lambda p: (not strong[p], not weak[p], p))
            keep = group[0]
            for p in group[1:]:
                if strong[p]:
                    continue            # 被真实路径引用的，绝不删
                dup_delete.append(p)
            _ = keep
    dup_set = set(dup_delete)

    # ── 未引用且不在「保留副本」之列
    unref_delete = [p for p in zf_files if not weak[p] and not strong[p] and p not in dup_set]

    # ── uploads 孤儿：库里没有任何 /uploads/ 引用
    up_files = [os.path.join(UP, f) for f in os.listdir(UP) if os.path.isfile(os.path.join(UP, f))]
    up_orphan = []
    for p in up_files:
        name = os.path.basename(p)
        base = SIZE_VARIANT.sub("", os.path.splitext(name)[0])
        if name in corpus or base in corpus:
            continue
        up_orphan.append(p)

    # ── docs 备份文件
    doc_baks = [os.path.join(DOCS, f) for f in os.listdir(DOCS) if ".bak" in f]

    def sz(paths):
        return sum(os.path.getsize(p) for p in paths)

    print(f"[zbfiles] {len(zf_files)} 文件 / {total_bytes/1024/1024:.1f} MB")
    print(f"  重复组 {dup_groups} 个 → 删 {len(dup_delete)} 个 / {sz(dup_delete)/1024/1024:.1f} MB（强引用副本一律保留）")
    print(f"  强引用文件 {sum(1 for v in strong.values() if v)} 个（永不删除）")
    print(f"  未引用       → 删 {len(unref_delete)} 个 / {sz(unref_delete)/1024/1024:.1f} MB")
    print(f"  uploads 孤儿 → 删 {len(up_orphan)} 个 / {sz(up_orphan)/1024:.0f} KB")
    print(f"  docs .bak    → 删 {len(doc_baks)} 个 / {sz(doc_baks)/1024:.0f} KB")
    freed = sz(dup_delete) + sz(unref_delete) + sz(up_orphan) + sz(doc_baks)
    print(f"  合计可释放 ≈ {freed/1024/1024:.1f} MB（{freed/1024/1024/1024:.2f} GB）")

    if not args.apply:
        print("\n[dry-run] 未删除任何文件。加 --apply 执行（会先打包备份）。")
        for p in sorted(unref_delete, key=lambda x: -os.path.getsize(x))[:10]:
            print("  UNREF", os.path.relpath(p, ZB), os.path.getsize(p) // 1024, "KB")
        return

    ts = time.strftime("%Y%m%d-%H%M%S")
    bdir = os.path.join(ZB, "_backup", f"p4-{ts}")
    os.makedirs(bdir, exist_ok=True)
    killlist = {
        "ts": ts,
        "corpus_mb": round(len(corpus) / 1024 / 1024, 1),
        "zbfiles_total": len(zf_files),
        "zbfiles_total_mb": round(total_bytes / 1024 / 1024, 1),
        "duplicates": [{"path": os.path.relpath(p, ZB), "size": os.path.getsize(p), "md5": md5(p)} for p in dup_delete],
        "unreferenced": [{"path": os.path.relpath(p, ZB), "size": os.path.getsize(p)} for p in unref_delete],
        "uploads_orphan": [os.path.relpath(p, ZB) for p in up_orphan],
        "docs_bak": [os.path.relpath(p, ZB) for p in doc_baks],
        "freed_mb": round(freed / 1024 / 1024, 1),
    }
    kl = os.path.join(bdir, "killlist.json")
    io.open(kl, "w", encoding="utf-8").write(json.dumps(killlist, ensure_ascii=False, indent=1))

    # 备份：前端源码 + docs + 小体积待删文件（docs .bak / uploads 孤儿）
    zpath = os.path.join(bdir, "p4-backup.zip")
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        z.write(kl, "killlist.json")
        for root in [os.path.join(ZB, "rust", "web", "src"), DOCS]:
            for dirpath, _, files in os.walk(root):
                for f in files:
                    p = os.path.join(dirpath, f)
                    if os.path.getsize(p) > 8 * 1024 * 1024:
                        continue
                    z.write(p, os.path.relpath(p, ZB))
        for p in up_orphan + doc_baks:
            z.write(p, os.path.relpath(p, ZB))
    print(f"[backup] {zpath}  {os.path.getsize(zpath)/1024/1024:.1f} MB")

    removed = 0
    for p in dup_delete + unref_delete + up_orphan + doc_baks:
        try:
            os.remove(p)
            removed += 1
        except OSError as e:
            print("  ! 删除失败", p, e)
    # 清掉空目录
    for root, dirs, files in os.walk(ZF, topdown=False):
        if not os.listdir(root):
            try:
                os.rmdir(root)
            except OSError:
                pass
    left = sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(ZF) for f in fs)
    print(f"[done] 删除 {removed} 个文件，zbfiles 现在 {left/1024/1024:.1f} MB（原 {total_bytes/1024/1024:.1f} MB）")


if __name__ == "__main__":
    main()
