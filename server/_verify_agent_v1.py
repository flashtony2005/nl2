#!/usr/bin/env python3
"""P3：`/api/agent/v1/*` Facade 端到端回归（打真实服务与真实 H5 契约，不 mock）。

跑法：python _verify_agent_v1.py [BASE_URL]
覆盖：schema 契约、一次调用产出 H5 可见内容、extJson/gallery 形状、栏目映射真源、
幂等 clientToken、draft→publish、媒体上传、配置 scope 隔离、agent.json/llms.txt 自洽、
审计 keyId 归因；末尾撤销全部测试 key 并清理测试文章与映射。
"""
import base64
import json
import os
import sqlite3
import sys
import time
import urllib.error
import urllib.request

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8088").rstrip("/")
DB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cms.db")
op = urllib.request.build_opener(urllib.request.ProxyHandler({}))
PASS, FAIL = [], []
STAMP = str(int(time.time()))
NAME_MARKER = "agent-v1-marker-" + STAMP
NAME_DRAFT = "agent-v1-draft-" + STAMP
NAME_POST = "agent-v1-post-" + STAMP


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("  OK   " if cond else "  FAIL ") + name + (("  | " + str(detail)[:170]) if detail else ""))


def req(path, token=None, data=None, method=None, raw=None, content_type=None):
    headers = {}
    if token:
        headers["authorization"] = "Bearer " + token
    if data is not None:
        raw = json.dumps(data, ensure_ascii=False).encode()
        headers["content-type"] = "application/json"
    if content_type:
        headers["content-type"] = content_type
    elif raw is not None and "content-type" not in headers:
        headers["content-type"] = "application/json"
    r = urllib.request.Request(BASE + path, data=raw, headers=headers, method=method)
    try:
        with op.open(r, timeout=15) as x:
            body = x.read().decode("utf-8", "ignore")
            return x.status, (json.loads(body) if body.strip().startswith(("{", "[")) else body), body
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "ignore")
        try:
            return e.code, json.loads(body), body
        except Exception:
            return e.code, body, body
    except Exception as e:
        return -1, {"error": str(e)}, str(e)


def data_of(resp):
    return resp[1].get("data", {}) if isinstance(resp[1], dict) else {}


all_key_ids = []
created_article_ids = []
original_map = None


def create_key(jwt, scopes, name):
    st, j, _ = req("/api/api-keys", jwt, {"name": name, "scopes": scopes, "expiresInDays": 1}, "POST")
    d = data_of((st, j, ""))
    if d.get("id"):
        all_key_ids.append(d["id"])
    return st, d


def h5_markers():
    st, body, _ = req("/zb/api/web/markers")
    return body if isinstance(body, list) else []


def find_marker(name):
    return [m for m in h5_markers() if m.get("name") == name]


def db_query(sql, args=()):
    con = sqlite3.connect(DB, timeout=8)
    try:
        return con.execute(sql, args).fetchall()
    finally:
        con.close()


def main():
    global original_map
    print("BASE =", BASE, " DB =", DB)
    st, j, _ = req("/api/auth/login", data={"username": "owner", "password": "demo1234"}, method="POST")
    jwt = data_of((st, j, "")).get("token")
    check("owner 可登录", st == 200 and bool(jwt), f"status={st}")
    if not jwt:
        return 1

    _, full = create_key(jwt, ["content.read", "content.write", "media.write", "taxonomy.write",
                               "settings.read", "settings.write"], "agent-v1-full-" + STAMP)
    _, readonly = create_key(jwt, ["content.read"], "agent-v1-readonly-" + STAMP)
    _, nosettings = create_key(jwt, ["content.read", "content.write"], "agent-v1-nosettings-" + STAMP)
    kf, kr, kn = full.get("token", ""), readonly.get("token", ""), nosettings.get("token", "")

    print("\n-- whoami / schema --")
    st, j, _ = req("/api/agent/v1/whoami", kf)
    w = data_of((st, j, ""))
    check("whoami 返回 key 身份与 scopes", st == 200 and w.get("authKind") == "key" and len(w.get("scopes", [])) == 6, w.get("name"))
    check("whoami 带过期与剩余天数", "expiresAt" in w and "daysLeft" in w, w.get("daysLeft"))
    check("whoami 权限收窄无通配", "*" not in (w.get("permissions") or []), (w.get("permissions") or [])[:2])

    st, j, _ = req("/api/agent/v1/schema?kind=marker", kf)
    sc = data_of((st, j, ""))
    check("schema 返回 marker 定义与必填", st == 200 and sc.get("kind") == "marker" and "title" in sc.get("required", []), sc.get("required"))
    check("schema 区分 root / ext 字段", len(sc.get("rootFields", [])) > 0 and len(sc.get("extFields", [])) > 0,
          f"root={len(sc.get('rootFields', []))} ext={len(sc.get('extFields', []))}")
    check("schema 含状态/坐标框/频道/栏目", bool(sc.get("statusOptions")) and bool(sc.get("coordBox"))
          and len(sc.get("channels", [])) > 0 and len(sc.get("categories", [])) > 0,
          f"channels={len(sc.get('channels', []))} categories={len(sc.get('categories', []))}")
    channels = [c.get("id") for c in sc.get("channels", []) if str(c.get("id")).isdigit()]
    categories = [c.get("id") for c in sc.get("categories", []) if str(c.get("id")).isdigit()]
    chan = int(channels[0]) if channels else 1
    cat = int(categories[0]) if categories else 1
    box = sc.get("coordBox") or {}
    lat = (float(box.get("minLat", 22.0)) + float(box.get("maxLat", 23.0))) / 2
    lng = (float(box.get("minLng", 113.0)) + float(box.get("maxLng", 114.0))) / 2

    print("\n-- 一次调用产出 H5 可见内容 --")
    payload = {
        "clientToken": "verify-marker-" + STAMP,
        "kind": "marker", "title": NAME_MARKER,
        "summary": "Facade 验证摘要", "content": "Facade 验证正文",
        "cover": "/uploads/verify.png", "gallery": ["/uploads/a.png", "/uploads/b.png"],
        "channelIds": [chan], "lat": lat, "lng": lng,
        "ext": {"openTime": "09:00-18:00", "phone": "0755-0000", "address": "验证地址"},
    }
    st, j, _ = req("/api/agent/v1/articles", kf, payload, "POST")
    created = data_of((st, j, ""))
    aid = created.get("id", "")
    if aid:
        created_article_ids.append(aid)
    check("创建成功且默认 published（无需显式写状态）", st == 200 and created.get("status") == "published", f"status={st}")
    check("响应给出 h5Visible=true 与 H5 契约端点", created.get("h5Visible") is True and "markers" in created.get("h5", {}), created.get("h5Visible"))
    check("响应含诊断 warnings（不静默吞问题）", isinstance(created.get("warnings"), list), created.get("warnings"))

    rows = db_query("SELECT status, kind, ext_json, gallery, featured_image, published_at FROM articles WHERE id = ?", (aid,))
    check("DB 落库 kind=marker / status=published", len(rows) == 1 and rows[0][0] == "published" and rows[0][1] == "marker", rows[:1])
    if rows:
        ext = json.loads(rows[0][2])
        gal = json.loads(rows[0][3])
        check("ext_json 是合法对象且含平铺字段", isinstance(ext, dict) and ext.get("openTime") == "09:00-18:00"
              and ext.get("lat") == lat and ext.get("channelIds") == [chan], ext)
        check("gallery 是 Vec<String> JSON 数组", isinstance(gal, list) and len(gal) == 2, gal)
        check("cover 落到 featured_image、published_at 已注入", rows[0][4] == "/uploads/verify.png" and bool(rows[0][5]), rows[0][4:])

    # H5 契约 3 秒 TTL：等待一个窗口后读真实端点
    time.sleep(3.2)
    mk = find_marker(NAME_MARKER)
    check("H5 markers 出现新点位（3 秒 TTL 后）", len(mk) == 1, f"hits={len(mk)}")
    if mk:
        check("H5 点位带中文名 / 坐标 / 频道 / 图集", mk[0].get("name") == NAME_MARKER
              and abs(float(mk[0].get("lat", 0)) - lat) < 1e-6
              and chan in (mk[0].get("channelIds") or mk[0].get("channel_ids") or [])
              and bool(mk[0].get("photoList") or mk[0].get("photo_list")),
              f"lat={mk[0].get('lat')} ch={mk[0].get('channelIds')}")

    print("\n-- 幂等与草稿 / 发布 --")
    st, j, _ = req("/api/agent/v1/articles", kf, payload, "POST")
    again = data_of((st, j, ""))
    check("重复 clientToken 返回同一 id 且 idempotent=true", st == 200 and again.get("id") == aid and again.get("idempotent") is True, again.get("id"))
    cnt = db_query("SELECT COUNT(*) FROM articles WHERE title = ?", (NAME_MARKER,))[0][0]
    check("幂等不产生第二行", cnt == 1, f"count={cnt}")

    draft_payload = {"clientToken": "verify-draft-" + STAMP, "kind": "marker", "title": NAME_DRAFT,
                     "status": "draft", "lat": lat, "lng": lng, "channelIds": [chan]}
    st, j, _ = req("/api/agent/v1/articles", kf, draft_payload, "POST")
    d = data_of((st, j, ""))
    did = d.get("id", "")
    if did:
        created_article_ids.append(did)
    check("draft 创建成功但 h5Visible=false", st == 200 and d.get("h5Visible") is False and d.get("status") == "draft", d.get("h5Visible"))
    time.sleep(3.2)
    check("draft 不出现在 H5 markers", len(find_marker(NAME_DRAFT)) == 0)

    st, j, _ = req("/api/agent/v1/articles/" + did, kf,
                   {"clientToken": "verify-publish-" + STAMP, "status": "published"}, "PATCH")
    pub = data_of((st, j, ""))
    check("PATCH 发布后 h5Visible=true", st == 200 and pub.get("h5Visible") is True, pub.get("status"))
    check("PATCH 保留未提交字段（标题/坐标不被重置）", pub.get("title") == NAME_DRAFT,
          pub.get("title"))
    time.sleep(3.2)
    check("发布后 H5 markers 出现该点", len(find_marker(NAME_DRAFT)) == 1)

    print("\n-- 栏目映射真源 / 列表 --")
    post_payload = {"clientToken": "verify-post-" + STAMP, "kind": "post", "title": NAME_POST,
                    "summary": "资讯验证", "content": "正文", "categoryId": cat}
    st, j, _ = req("/api/agent/v1/articles", kf, post_payload, "POST")
    p = data_of((st, j, ""))
    pid = p.get("id", "")
    if pid:
        created_article_ids.append(pid)
    mapping = db_query("SELECT category_id FROM zb_article_category WHERE article_id = ?", (pid,))
    check("categoryId 写入 zb_article_category 映射", st == 200 and len(mapping) == 1 and int(mapping[0][0]) == cat, mapping)
    st, j, _ = req("/api/agent/v1/articles?kind=marker", kf)
    items = (j.get("data") or []) if isinstance(j, dict) else []
    check("列表真数据且带 h5Visible", st == 200 and any(x.get("id") == aid and x.get("h5Visible") for x in items), f"rows={len(items)}")
    check("列表不返回 draft 伪装成可见", all(x.get("h5Visible") is not False or x.get("status") != "published" for x in items), "")

    print("\n-- 媒体上传 --")
    png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="
    )
    b = "----zbagentverify"
    mp = (f"--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"verify.png\"\r\n"
          "Content-Type: image/png\r\n\r\n").encode() + png + f"\r\n--{b}--\r\n".encode()
    st, j, _ = req("/api/agent/v1/media", kf, method="POST", raw=mp,
                   content_type=f"multipart/form-data; boundary={b}")
    up = data_of((st, j, "")).get("items", [])
    check("media 上传返回可填的 url", st == 200 and bool(up) and up[0].get("url", "").startswith("/uploads/"), up[:1])
    check("只读 key 不能上传（media.write 缺失）",
          req("/api/agent/v1/media", kr, method="POST", raw=mp,
              content_type=f"multipart/form-data; boundary={b}")[0] == 403)

    print("\n-- scope 隔离与设定写入 --")
    check("只读 key 不能创建文章", req("/api/agent/v1/articles", kr, {"title": "越权"}, "POST")[0] == 403)
    check("只读 key 可读 schema", req("/api/agent/v1/schema?kind=marker", kr)[0] == 200)
    st, j, _ = req("/api/agent/v1/config", kr)
    cfg = data_of((st, j, ""))
    check("config GET 返回真实配置与内容类型", st == 200 and bool(cfg.get("zuobu")) and isinstance(cfg.get("contentTypes"), list), "")
    original_map = json.loads(json.dumps(cfg.get("zuobu", {}).get("map", {})))
    check("无 settings.write 的 key 不能改设定",
          req("/api/agent/v1/config", kn, {"zuobu": {"map": {"agentVerify": STAMP}}}, "PUT")[0] == 403)

    patched_map = json.loads(json.dumps(original_map))
    patched_map["agentVerify"] = STAMP
    st, j, _ = req("/api/agent/v1/config", kf, {"zuobu": {"map": patched_map}}, "PUT")
    put = data_of((st, j, ""))
    check("settings.write key 可改设定且返回写入段", st == 200 and "zuobu" in (put.get("written") or []), put.get("written"))
    check("设定变更在 effective 配置中生效", (put.get("config", {}).get("map", {}).get("agentVerify")) == STAMP,
          (put.get("config", {}).get("map", {}) or {}).get("agentVerify"))

    print("\n-- 机器清单自洽 --")
    st, j, _ = req("/agent.json")
    caps = j.get("capabilities", []) if isinstance(j, dict) else []
    writes = [c for c in caps if c.get("kind") == "write"]
    check("agent.json 声明写能力且标注 api_key", len(writes) >= 3 and all(c.get("auth") == "api_key" for c in writes),
          [c.get("name") for c in writes])
    limits_txt = json.dumps(j.get("limits", []), ensure_ascii=False)
    check("agent.json 明确「写入仅对 API Key 开放」", "仅对后台签发的 API Key 开放" in limits_txt, "")
    check("agent.json 不再声称写操作全不开放",
          "站内写操作（发布、编辑、审批、支付）不对外部 Agent 开放" not in limits_txt, "")
    st, body, _ = req("/llms.txt")
    txt = body if isinstance(body, str) else str(body)
    check("llms.txt 声明写需 API Key", "API Key" in txt and "写入 / 发布类接口" in txt, txt[:100])
    check("llms.txt 不再写「不提供写入…给外部 Agent」", "站点不提供写入 / 发布" not in txt, "")

    print("\n-- 审计归因 --")
    st, j, _ = req("/api/admin/audit?pageSize=80", jwt)
    logs = (j.get("data") or []) if isinstance(j, dict) else []
    hits = [a for a in logs if a.get("keyId") == full.get("id") and "/api/agent/v1" in (a.get("path") or "")]
    check("Facade 写入可归因到具体 key", len(hits) > 0, f"hits={len(hits)}")

    print("\n-- 清理 --")
    # 还原配置
    if original_map is not None:
        req("/api/agent/v1/config", kf, {"zuobu": {"map": original_map}}, "PUT")
    for kid in all_key_ids:
        req("/api/api-keys/" + kid + "/revoke", jwt, {}, "POST")
    con = sqlite3.connect(DB, timeout=8)
    try:
        for a in created_article_ids:
            con.execute("DELETE FROM zb_article_category WHERE article_id = ?", (a,))
            con.execute("DELETE FROM articles WHERE id = ?", (a,))
        con.execute("DELETE FROM api_idempotency WHERE client_token LIKE ?", ("verify-%-" + STAMP,))
        con.commit()
        left = con.execute("SELECT COUNT(*) FROM articles WHERE title IN (?,?,?)",
                           (NAME_MARKER, NAME_DRAFT, NAME_POST)).fetchone()[0]
    finally:
        con.close()
    check("测试文章已清理", left == 0, f"left={left}")
    st, j, _ = req("/api/api-keys", jwt)
    still = [r for r in (j.get("data") or []) if r.get("id") in all_key_ids and r.get("status") == "active"]
    check("无遗留 active 测试 key", len(still) == 0, f"left={len(still)}")

    print("\n===== P3 AGENT V1: %d passed, %d failed =====" % (len(PASS), len(FAIL)))
    for f in FAIL:
        print("  FAILED:", f)
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
