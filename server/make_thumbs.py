#!/usr/bin/env python3
"""批量预生成素材缩略图（落盘静态文件）。

背景（2026-11-07 实测）：`zbfiles/` 下 166 张素材共 859.6 MB，单张最大 25 MB。
原来 `/file/api/download/thumb/512/...` 在 async handler 里现场解码 + 缩放，
冷启动首屏要 1–2 秒，而且会阻塞 tokio worker。离线预生成之后，handler 先读
静态文件（几毫秒），未命中才回退现场生成。

用法：
    cd rust/server
    python make_thumbs.py            # 增量（已生成且比源文件新的跳过）
    python make_thumbs.py --force    # 全部重生成

输出：
    server/thumbs/256/<相对 zbfiles 的路径>.jpg
    server/thumbs/512/<相对 zbfiles 的路径>.jpg
"""

import os
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "zbfiles"))
OUT = os.path.join(HERE, "thumbs")
SIZES = (256, 512)
EXTS = {".jpg", ".jpeg", ".png", ".webp"}


def collect() -> list[str]:
    files: list[str] = []
    for dirpath, _dirnames, names in os.walk(ROOT):
        for n in names:
            if os.path.splitext(n)[1].lower() in EXTS:
                files.append(os.path.join(dirpath, n))
    return files


def main() -> int:
    if not os.path.isdir(ROOT):
        print(f"[ERROR] 素材根目录不存在：{ROOT}")
        return 1
    force = "--force" in sys.argv
    files = collect()
    print(f"[make_thumbs] 源目录 {ROOT}")
    print(f"[make_thumbs] 图片 {len(files)} 张，尺寸 {SIZES}，force={force}")

    made = skipped = failed = 0
    out_bytes = 0
    for i, src in enumerate(files, 1):
        rel = os.path.relpath(src, ROOT).replace("\\", "/")
        for size in SIZES:
            dst = os.path.join(OUT, str(size), *rel.split("/"))
            dst = os.path.splitext(dst)[0] + ".jpg"
            if not force and os.path.exists(dst) and os.path.getmtime(dst) >= os.path.getmtime(src):
                skipped += 1
                continue
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            try:
                with Image.open(src) as im:
                    im = im.convert("RGB")
                    im.thumbnail((size, size), Image.Resampling.LANCZOS)
                    im.save(dst, "JPEG", quality=82, optimize=True, progressive=True)
                made += 1
                out_bytes += os.path.getsize(dst)
            except Exception as e:  # 损坏文件不阻断整批
                failed += 1
                print(f"  FAIL {rel}: {e}")
        if i % 20 == 0:
            print(f"  {i}/{len(files)} …")

    print(f"[make_thumbs] 新生成 {made}，跳过 {skipped}，失败 {failed}，"
          f"新增 {out_bytes / 1048576:.1f} MB")
    return 0 if failed == 0 else 2


if __name__ == "__main__":
    raise SystemExit(main())
