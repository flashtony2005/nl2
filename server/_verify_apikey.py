#!/usr/bin/env python3
"""P1：API Key 端到端回归（只读断言 + 临时 key 自动撤销）。

用法：python _verify_apikey.py [BASE_URL]
所有断言都打真实服务，不 mock。创建的 key 在末尾统一 revoke。
"""
import json
import os
import sqlite3
import sys
import urllib.error
import urllib.request

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8088").rstrip("/")
DB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cms.db")
op = urllib.request.build_opener(urllib.request.ProxyHandler({}))

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("  OK   " if cond else "  FAIL ") + name + (("  | " + str(detail)[:160]) if detail else ""))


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
        with op.open(r, timeout=12) as x:
            body = x.read().decode("utf-8", "ignore")
            return x.status, (json.loads(body) if body.strip().startswith("{") else body), body
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "ignore")
        return e.code, (json.loads(body) if body.strip().startswith("{") else body), body
    except Exception as e:
        return -1, {"error": str(e)}, str(e)


def data_of(resp):
    return resp[1].get("data", {}) if isinstance(resp[1], dict) else {}


created_ids = []


def create_key(jwt, scopes, days=30, name="verify-p1"):
    st, j, _ = req("/api/api-keys", jwt, {"name": name, "scopes": scopes, "expiresInDays": days}, "POST")
    d = data_of((st, j, ""))
    if st == 200 and d.get("id"):
        created_ids.append(d["id"])
    return st, d


def main():
    print("BASE =", BASE)
    st, j, _ = req("/api/auth/login", data={"username": "owner", "password": "demo1234"}, method="POST")
    jwt = data_of((st, j, "")).get("token")
    check("owner 可登录（JWT 路径未回归）", st == 200 and bool(jwt), f"status={st}")
    if not jwt:
        print("无法登录，停止")
        return 1

    print("\n-- 未鉴权与 scope 目录 --")
    st, _, _ = req("/api/api-keys")
    check("未登录不能列出 key", st == 401, f"status={st}")
    st, d, _ = req("/api/api-keys/scopes", jwt)
    sc = data_of((st, d, ""))
    names = [x["name"] for x in sc.get("scopes", [])]
    check("scope 目录可读且不含通配 scope", st == 200 and "*" not in names and len(names) == 6, names)
    check("有效期有下限/上限且不允许永久", sc.get("minDays") == 1 and sc.get("maxDays") == 365 and sc.get("defaultDays") == 30, sc)

    print("\n-- 创建参数校验 --")
    for label, payload, expect in [
        ("空 scope 被拒", {"name": "x", "scopes": []}, 400),
        ("未知 scope 被拒", {"name": "x", "scopes": ["admin.all"]}, 400),
        ("重复 scope 被拒", {"name": "x", "scopes": ["content.read", "content.read"]}, 400),
        ("0 天被拒", {"name": "x", "scopes": ["content.read"], "expiresInDays": 0}, 400),
        ("366 天被拒", {"name": "x", "scopes": ["content.read"], "expiresInDays": 366}, 400),
        ("空名称被拒", {"name": "", "scopes": ["content.read"]}, 400),
    ]:
        st, _, _ = req("/api/api-keys", jwt, payload, "POST")
        check(label, st == expect, f"status={st}")

    print("\n-- 创建与只显示一次 --")
    st, k1 = create_key(jwt, ["content.read"], 30, "verify-p1-read")
    tok1 = k1.get("token", "")
    check("创建成功并返回明文 key", st == 200 and tok1.startswith("zbpat_") and len(tok1) == 6 + 8 + 1 + 40, f"status={st} len={len(tok1)}")
    check("返回体含一次性提示与有效期", "note" in k1 and k1.get("expiresAt", "") > "", k1.get("note"))
    st, lst, body = req("/api/api-keys", jwt)
    rows = (lst.get("data") or []) if isinstance(lst, dict) else []
    check("列表永不返回明文 key", st == 200 and tok1 not in json.dumps(lst, ensure_ascii=False), "token 泄漏检查")
    check("列表永不返回 key_hash", "key_hash" not in body.lower() and "keyHash" not in body, "")
    check("列表含 prefix / last4 / scopes / 状态", any(r.get("keyPrefix", "").startswith("zbpat_") and r.get("last4") and r.get("status") == "active" for r in rows), f"rows={len(rows)}")

    print("\n-- key 鉴权与最小权限 --")
    st, me, _ = req("/api/user/me", tok1)
    m = data_of((st, me, ""))
    check("key 可访问 /api/user/me", st == 200, f"status={st}")
    check("me 标注 authKind=key 与 keyId", m.get("authKind") == "key" and m.get("keyId") == k1.get("id"), m.get("authKind"))
    check("me 返回收窄后的权限（无通配）", "*" not in (m.get("permissions") or []), (m.get("permissions") or [])[:3])
    st, _, _ = req("/api/articles", tok1)
    check("content.read 可读文章", st == 200, f"status={st}")
    st, _, _ = req("/api/articles", tok1, {"title": "不应被创建"}, "POST")
    check("content.read 不能写文章", st == 403, f"status={st}")
    st, _, _ = req("/api/zuobu/config", tok1, {}, "PUT")
    check("content.read 不能改设定", st == 403, f"status={st}")

    print("\n-- 敏感接口显式拒绝 key（防扩散）--")
    # 请求体必须是合法 DTO，否则 Json/Multipart 提取器会在 handler 之前返回
    # 400/422 —— 那个 4xx 不能算「require_jwt 生效」的证据。
    for label, path, method, payload in [
        ("key 不能列出 key", "/api/api-keys", "GET", None),
        ("key 不能创建 key", "/api/api-keys", "POST", {"name": "evil", "scopes": ["content.read"]}),
        ("key 不能查审计", "/api/admin/audit", "GET", None),
        ("key 不能改密", "/api/me/password", "POST", {"oldPassword": "x", "newPassword": "yyyyyyyy"}),
        ("key 不能改资料", "/api/me/profile", "POST", {"nickname": "x"}),
        ("key 不能踢下线", "/api/admin/users/1/revoke-sessions", "POST", {}),
        ("key 不能邀请成员", "/api/team/users", "POST", {"username": "eviluser", "nickname": "x", "role": "viewer"}),
        ("key 不能重新播种", "/api/admin/seed/zuobu", "POST", {}),
    ]:
        st, _, _ = req(path, tok1, payload, method)
        check(label, st in (401, 403), f"status={st}")
    # multipart 端点：合法 multipart 才能让 handler 真正执行到 require_jwt
    boundary = "----zbverify"
    mp = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.zip\"\r\n"
          "Content-Type: application/zip\r\n\r\nPK\x03\x04\r\n" + f"--{boundary}--\r\n").encode("latin-1")
    st, _, _ = req("/api/admin/templates", tok1, method="POST", raw=mp,
                   content_type=f"multipart/form-data; boundary={boundary}")
    check("key 不能上传模板（合法 multipart）", st in (401, 403), f"status={st}")

    print("\n-- 审计归因 --")
    st, audit, _ = req("/api/admin/audit?pageSize=50", jwt)
    alog = audit.get("data") if isinstance(audit, dict) else []
    hit = [a for a in alog if a.get("keyId") == k1.get("id")]
    check("审计日志含 keyId（可回答哪把 key 做的）", st == 200 and isinstance(alog, list) and len(hit) > 0, f"hits={len(hit)}")

    print("\n-- 伪造与畸形 key（fail closed）--")
    forged = tok1[:-1] + ("A" if tok1[-1] != "A" else "B")
    check("篡改一位即 401", req("/api/user/me", forged)[0] == 401)
    for bad in ["zbpat_", "zbpat_zzzzzzzz_x", "zbpat_12345678_short", "zbpat_12345678_" + "a" * 40]:
        check("畸形 key 401: " + bad[:24], req("/api/user/me", bad)[0] == 401)

    print("\n-- 过期（直改库，仅验证用）--")
    st, k2 = create_key(jwt, ["content.read"], 1, "verify-p1-expiry")
    tok2 = k2.get("token", "")
    exp_ok = False
    try:
        con = sqlite3.connect(DB, timeout=5)
        con.execute("UPDATE api_keys SET expires_at = ? WHERE id = ?", ("2020-01-01T00:00:00.000Z", k2["id"]))
        con.commit()
        con.close()
        exp_ok = req("/api/user/me", tok2)[0] == 401
    except Exception as e:
        print("    （直改库不可用：", e, "）")
    check("过期 key 立即 401", exp_ok, "DB=" + DB)

    print("\n-- rotate / revoke --")
    st, kr, _ = req("/api/api-keys/" + k1["id"] + "/rotate", jwt, {"expiresInDays": 7}, "POST")
    rotated = data_of((st, kr, ""))
    if rotated.get("id"):
        created_ids.append(rotated["id"])
    check("rotate 返回新明文与 rotatedFrom", st == 200 and rotated.get("token", "").startswith("zbpat_") and rotated.get("rotatedFrom") == k1["id"], f"status={st}")
    check("rotate 后旧 key 立即 401", req("/api/user/me", tok1)[0] == 401)
    check("rotate 后新 key 可用", req("/api/user/me", rotated.get("token", ""))[0] == 200)
    st, _, _ = req("/api/api-keys/" + k1["id"] + "/revoke", jwt, {}, "POST")
    check("重复撤销返回 404", st == 404, f"status={st}")

    print("\n-- settings.write 显式授权 --")
    st, k3 = create_key(jwt, ["content.read", "settings.read", "settings.write"], 7, "verify-p1-settings")
    tok3 = k3.get("token", "")
    st, me3, _ = req("/api/user/me", tok3)
    perms3 = data_of((st, me3, "")).get("permissions") or []
    check("settings.write key 具备 site.settings.update", st == 200 and "site.settings.update" in perms3, perms3[-3:])
    check("settings.write key 仍不能管理 key", req("/api/api-keys", tok3)[0] in (401, 403))

    print("\n-- JWT 零回归 --")
    check("owner JWT 仍能读文章", req("/api/articles", jwt)[0] == 200)
    check("owner JWT 仍能管理 key", req("/api/api-keys", jwt)[0] == 200)
    check("owner JWT 仍能查审计", req("/api/admin/audit", jwt)[0] == 200)

    print("\n-- 清理：撤销本次创建的所有 key --")
    for kid in created_ids:
        req("/api/api-keys/" + kid + "/revoke", jwt, {}, "POST")
    st, left, _ = req("/api/api-keys", jwt)
    still = [r for r in (left.get("data") or []) if r.get("id") in created_ids and r.get("status") == "active"]
    check("无遗留 active 测试 key", len(still) == 0, f"left={len(still)}")

    print("\n===== P1 API KEY: %d passed, %d failed =====" % (len(PASS), len(FAIL)))
    if FAIL:
        for f in FAIL:
            print("  FAILED:", f)
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
