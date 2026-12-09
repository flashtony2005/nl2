"""P3.6 去硬编码验证：配置 / 类型 schema / 种子外置 / 列白名单推导。

流程：起 turso + cms-server → 检查
  · GET /api/zuobu/config 的新配置段（上传限额、MIME 映射、媒体大类、音频 accept）
  · GET /api/zuobu/content-types 是否来自表（3 个类型 + 完整 field_schema/list_columns）
  · 往表里插一行新类型，接口立即返回 4 个（证明「加类型零代码」），随后清理
  · DB 侧确认迁移、列白名单对账所需的真实表结构
然后收尾。
"""
import copy
import json
import os
import sqlite3
import subprocess
import sys
import time
import urllib.error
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
time.sleep(10)


def get(path):
    with urllib.request.urlopen("http://127.0.0.1:8088" + path, timeout=15) as r:
        return json.loads(r.read())


out = []
con = None
tok = None


def call(path, body=None, token=None, method="POST", raw=None, ctype="application/json"):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    headers = {"Content-Type": ctype}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request("http://127.0.0.1:8088" + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        return json.loads(e.read())


def upload_bytes(token, n):
    b = "----p36boundary"
    pre = ('--%s\r\nContent-Disposition: form-data; name="file"; filename="t.png"\r\n'
           'Content-Type: image/png\r\n\r\n' % b).encode()
    raw = pre + b"x" * n + ("\r\n--%s--\r\n" % b).encode()
    return call("/api/upload", token=token, raw=raw, ctype="multipart/form-data; boundary=" + b)


try:
    cfg = get("/api/zuobu/config")["data"]
    up = cfg.get("upload", {})
    media = cfg.get("media", {})
    out.append("upload.limits: " + json.dumps(up.get("limits")))
    out.append("upload.maxBody: %s" % up.get("maxBody"))
    out.append("media.kindPrefixes: " + json.dumps(media.get("kindPrefixes")))
    out.append("media.defaultExt: %s  audioAccept: %s" % (media.get("defaultExt"), media.get("audioAccept")))
    out.append("media.mimeToExt 条数: %d  extToMime 条数: %d" % (
        len(media.get("mimeToExt") or {}), len(media.get("extToMime") or {})))
    assert up.get("maxBody"), "upload.maxBody 缺失"
    assert media.get("mimeToExt") and media.get("extToMime"), "MIME 映射缺失"

    types = get("/api/zuobu/content-types")["data"]
    out.append("content_types 接口返回: %d 个类型" % len(types))
    for t in types:
        widgets = [f.get("widget") for f in t.get("fieldSchema") or []]
        out.append("  %-7s prefix=%-2s default=%-5s fields=%-2d columns=%d homeSlots=%d widgets=%s" % (
            t["kind"], t.get("idPrefix"), t.get("isDefault"),
            len(t.get("fieldSchema") or []), len(t.get("listColumns") or []),
            len(t.get("homeSlots") or []), ",".join(dict.fromkeys(widgets))))
    assert len(types) == 3, "预期 3 个种子类型"
    by_kind = {t["kind"]: t for t in types}
    assert "coords" in [f["widget"] for f in by_kind["marker"]["fieldSchema"]]
    assert "routeMap" in [f["widget"] for f in by_kind["route"]["fieldSchema"]]
    assert all(t.get("fieldSchema") and t.get("listColumns") for t in types)

    con = sqlite3.connect(os.path.join(HERE, "cms.db"))
    cols = [r[1] for r in con.execute("PRAGMA table_info(content_types)").fetchall()]
    out.append("content_types 实际列: " + ", ".join(cols))
    assert "is_default" in cols and "field_schema" in cols
    vers = [r[0] for r in con.execute("SELECT version FROM _migrations ORDER BY version").fetchall()]
    out.append("已应用迁移末三条: " + ", ".join(vers[-3:]))
    rows = con.execute("SELECT key FROM site_settings WHERE key LIKE 'zuobu.%' ORDER BY key").fetchall()
    out.append("site_settings zuobu.* 行数: %d" % len(rows))

    # 「加一种类型零代码」：直接插一行，接口应立即多出这一个类型
    post = by_kind["post"]
    now = "2026-11-06T00:00:00.000Z"
    con.execute(
        "INSERT OR REPLACE INTO content_types "
        "(kind,tenant_id,label,tab_label,hint,icon,id_prefix,field_schema,list_columns,"
        " home_slots,sort_default,sort_order,is_default,enabled,created_at,updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        ("event", "t_demo", "活动", "活动", "临时活动类型（验证用）", "🎪", "e",
         json.dumps(post["fieldSchema"], ensure_ascii=False),
         json.dumps(post["listColumns"], ensure_ascii=False),
         json.dumps(post["homeSlots"], ensure_ascii=False), 0, 9, 0, 1, now, now),
    )
    con.commit()
    types2 = get("/api/zuobu/content-types")["data"]
    out.append("插入一行 event 后接口返回: %d 个类型，kinds=%s" % (
        len(types2), ",".join(t["kind"] for t in types2)))
    assert len(types2) == 4 and any(t["kind"] == "event" for t in types2), "新类型未即时生效"
    con.execute("DELETE FROM content_types WHERE kind = 'event'")
    con.commit()
    out.append("验证行已清理，剩余类型: %d" % len(get("/api/zuobu/content-types")["data"]))
    con.close()
    con = None

    # ── 运行期配置覆盖是否真的作用到上传闸门（不重启、不重编译）──
    tok = call("/api/auth/login", {"username": "owner", "password": "demo1234"})["data"]["token"]
    tight = copy.deepcopy(up)
    tight["limits"]["image"] = 1024
    put = call("/api/zuobu/config", {"upload": tight}, tok, "PUT")
    out.append("PUT upload 段: written=%s" % put.get("data", {}).get("written"))
    rejected = upload_bytes(tok, 2048)
    out.append("限额改小后上传 2KB: " + json.dumps(rejected, ensure_ascii=False)[:220])
    assert "超过" in json.dumps(rejected, ensure_ascii=False), "上传闸门没读到新限额"
    call("/api/zuobu/config/upload", token=tok, method="DELETE")  # 恢复文件默认值
    tok = None
    accepted = upload_bytes(call("/api/auth/login", {"username": "owner", "password": "demo1234"})["data"]["token"], 2048)
    out.append("恢复默认后上传 2KB: ok=%s items=%d" % (
        accepted.get("ok"), len(accepted.get("data", {}).get("items") or [])))
    assert accepted.get("data", {}).get("items"), "恢复默认后上传仍失败"
    # 清掉验证生成的文件（内容是占位字节，不是真图片）
    for it in accepted["data"]["items"]:
        p = os.path.join(HERE, "uploads", it["url"].rstrip("/").split("/")[-1])
        try:
            os.remove(p)
        except OSError:
            pass

    seed = call("/api/admin/seed/zuobu", token=call(
        "/api/auth/login", {"username": "owner", "password": "demo1234"})["data"]["token"])
    out.append("POST /api/admin/seed/zuobu: " + json.dumps(seed.get("data"), ensure_ascii=False)[:220])
    assert seed.get("data", {}).get("source"), "种子来源未返回"
    out.append("ALL CHECKS PASSED")
except Exception as e:
    out.append("FAILED: %r" % (e,))
finally:
    if tok:
        try:
            call("/api/zuobu/config/upload", token=tok, method="DELETE")
        except Exception:
            pass
    if con:
        try:
            con.execute("DELETE FROM content_types WHERE kind = 'event'")
            con.commit()
            con.close()
        except Exception:
            pass
    for p in (p2, p1):
        try:
            p.terminate()
        except Exception:
            pass
    time.sleep(1)
    for p in (p2, p1):
        try:
            p.kill()
        except Exception:
            pass

print("\n".join(out))
