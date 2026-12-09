"""P3.6 验证：景区配置出口。

流程：起 turso + cms-server → GET /api/zuobu/config → 检查
  · 文件默认值是否加载（map.bounds / projection / view / image）
  · site_settings 的 zuobu.* 是否已从 zb_scenic_config 回填
  · 上传限额 / 音频后缀 / id 前缀是否来自配置而非代码
然后收尾。
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)

env = os.environ.copy()
env["TURSO_LOCAL_DB"] = os.path.join(HERE, "cms.db")

p1 = subprocess.Popen([sys.executable, "-u", "turso_local.py"], env=env,
                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(3)
p2 = subprocess.Popen([os.path.join(HERE, "target", "debug", "cms-server.exe")],
                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(9)


def get(path):
    with urllib.request.urlopen("http://127.0.0.1:8088" + path, timeout=15) as r:
        return json.loads(r.read())


out = []
try:
    cfg = get("/api/zuobu/config")["data"]
    out.append("顶层段: " + ", ".join(sorted(cfg.keys())))
    out.append("map: " + json.dumps(cfg.get("map"), ensure_ascii=False, indent=None))
    out.append("upload.limits: " + json.dumps(cfg.get("upload", {}).get("limits")))
    out.append("media.audioExts: " + json.dumps(cfg.get("media", {}).get("audioExts")))
    out.append("content.idPrefixes: " + json.dumps(cfg.get("content", {}).get("idPrefixes")))

    # 直接读 DB，确认 site_settings 里已经有 zuobu.* 键（ensure_from_scenic 生效）
    import sqlite3
    con = sqlite3.connect(os.path.join(HERE, "cms.db"))
    rows = con.execute(
        "SELECT key, substr(value,1,120) FROM site_settings WHERE key LIKE 'zuobu.%' ORDER BY key"
    ).fetchall()
    out.append("site_settings zuobu.* 行数: %d" % len(rows))
    for k, v in rows:
        out.append("  %-24s %s" % (k, v))
    con.close()
finally:
    for p in (p2, p1):
        try:
            p.terminate()
        except Exception:
            pass

print("\n".join(out))
