#!/usr/bin/env python3
"""安全加固端到端回归（2026-11-07）。

针对实测复现过的四个风险做「修复后」验证，并同时验证正常业务没有被误伤。
用法：python _verify_security.py [base_url]   默认 http://127.0.0.1:8088
退出码 0 = 全绿，非 0 = 有断言失败。
"""
import base64
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8088").rstrip("/")
OP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
PASS = FAIL = 0
CREATED = []


def check(label, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  PASS  {label}" + (f"  [{detail}]" if detail else ""))
    else:
        FAIL += 1
        print(f"  FAIL  {label}" + (f"  [{detail}]" if detail else ""))


def req(path, headers=None, data=None, method=None):
    r = urllib.request.Request(BASE + path, data=data, headers=headers or {}, method=method)
    try:
        with OP.open(r, timeout=10) as x:
            return x.status, dict(x.headers), x.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()
    except Exception as e:
        return -1, {}, str(e).encode()


def b64(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def jwt(secret, payload, alg="HS256", omit_exp=False):
    h = b64(json.dumps({"alg": alg, "typ": "JWT"}, separators=(",", ":")).encode())
    p = dict(payload)
    if omit_exp:
        p.pop("exp", None)
    ps = b64(json.dumps(p, separators=(",", ":")).encode())
    sig = "" if alg == "none" else b64(
        hmac.new(secret.encode(), f"{h}.{ps}".encode(), hashlib.sha256).digest()
    )
    return f"{h}.{ps}.{sig}"


def login():
    st, _, b = req(
        "/api/auth/login",
        {"content-type": "application/json"},
        json.dumps({"username": "owner", "password": "demo1234"}).encode(),
        "POST",
    )
    if st != 200:
        return None, st
    d = json.loads(b)
    return d.get("token") or d.get("data", {}).get("token"), st


def upload(token, name, body, ctype):
    bd = "----zb" + uuid.uuid4().hex
    data = (
        f'--{bd}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\n'
        f"Content-Type: {ctype}\r\n\r\n"
    ).encode() + body + f"\r\n--{bd}--\r\n".encode()
    return req(
        "/api/upload",
        {"authorization": "Bearer " + token, "content-type": "multipart/form-data; boundary=" + bd},
        data,
        "POST",
    )


PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="
)

print(f"=== 安全回归 {BASE} ===")

# ── 1. JWT 默认密钥不再可伪造 ───────────────────────────────────────────
print("\n[1] JWT 密钥")
now = int(time.time())
claims = {"sub": "u_owner", "username": "owner", "role": "owner",
          "tenant": "t_demo", "tv": 1, "exp": now + 3600}
forged = jwt("dev-secret-change-me", claims)
st, _, b = req("/api/user/me", {"authorization": "Bearer " + forged})
check("历史默认密钥签发的 owner token 被拒绝", st == 401, f"status={st} body={b[:70].decode('utf-8','ignore')}")
st, _, b = req("/api/articles", {"authorization": "Bearer " + forged})
check("伪造 token 读不到内容表", st == 401, f"status={st}")
none_tok = jwt("", claims, alg="none")
st, _, b = req("/api/user/me", {"authorization": "Bearer " + none_tok})
check("alg=none token 被拒绝", st == 401, f"status={st}")
st, _, b = req("/api/user/me", {"authorization": "Bearer " + jwt("x" * 32, claims, omit_exp=True)})
check("缺 exp 的 token 被拒绝", st == 401, f"status={st}")

token, st = login()
check("正常登录仍可用", st == 200 and bool(token), f"status={st}")
if not token:
    print("\n无法登录，后续检查中止")
    sys.exit(1)
st, _, b = req("/api/articles", {"authorization": "Bearer " + token})
check("合法 token 仍能读内容表", st == 200 and len(b) > 1000, f"status={st} len={len(b)}")
st, _, b = req("/api/auth/login", {"content-type": "application/json"},
               json.dumps({"username": "x" * 500, "password": "a"}).encode(), "POST")
check("超长用户名被拒（防 login_locks 撑爆）", st == 400, f"status={st}")

# ── 2. 任意文件读取被封 ────────────────────────────────────────────────
print("\n[2] 文件下载路径")
evil = [
    "/file/api/download/F:/project/zb/rust/server/cms.db",
    "/file/api/download/C:/Windows/win.ini",
    "/file/api/download/../../../../server/src/auth.rs",
    "/file/api/download/..%5C..%5C..%5Cserver%5Csrc%5Cauth.rs",
    "/file/api/download/Upload/Picture/../../../cms.db",
]
for p in evil:
    st, _, b = req(p)
    leak = b.startswith(b"SQLite format 3") or b"argon2" in b or b"[fonts]" in b or b"dev-secret" in b
    check(f"不泄露文件内容: {p[-52:]}", not leak, f"status={st} len={len(b)}")
# 正常素材必须仍可取回
st, _, b = req("/zb/api/web/markers")
photo = json.loads(b)[0].get("photo") if st == 200 else ""
if photo:
    st, h, b = req("/file/api/download/" + photo)
    check("合法素材路径仍可访问", st == 200 and h.get("content-type", "").startswith("image/"),
          f"status={st} type={h.get('content-type')} len={len(b)}")
else:
    check("取到合法素材路径", False)

# ── 3. 上传白名单 ──────────────────────────────────────────────────────
print("\n[3] 上传扩展名")
payload = b'<html><body><script>document.title="XSS_PROOF"</script></body></html>'
for name, ct in [("evil.html", "text/html"), ("evil.svg", "image/svg+xml"),
                 ("evil.php", "application/x-httpd-php"), ("evil.js", "text/javascript")]:
    st, _, b = upload(token, name, payload, ct)
    check(f"拒绝上传 .{name.rsplit('.', 1)[1]}", st in (400, 415), f"status={st} {b[:70].decode('utf-8','ignore')}")
st, _, b = upload(token, "ok.png", PNG, "image/png")
ok_png = st == 200
check("正常 .png 上传仍可用", ok_png, f"status={st}")
uploaded_url = ""
if ok_png:
    uploaded_url = json.loads(b)["data"]["items"][0]["url"]
    CREATED.append("uploads/" + uploaded_url.rsplit("/", 1)[-1])
    st, h, b = req(uploaded_url)
    csp = h.get("content-security-policy", "")
    check("上传物带隔离 CSP + nosniff",
          st == 200 and "sandbox" in csp and h.get("x-content-type-options") == "nosniff",
          f"status={st} csp={csp[:40]!r}")

# ── 4. 安全响应头 & 未鉴权面 ───────────────────────────────────────────
print("\n[4] 响应头与鉴权面")
st, h, b = req("/")
for k, want in [("x-content-type-options", "nosniff"),
                ("x-frame-options", "SAMEORIGIN"),
                ("referrer-policy", "strict-origin-when-cross-origin")]:
    check(f"全局头 {k}", h.get(k) == want, f"got={h.get(k)!r}")
for path, method in [("/api/zuobu/config", "PUT"), ("/api/admin/seed/zuobu", "POST"),
                     ("/api/upload", "POST"), ("/api/articles", "POST"),
                     ("/api/admin/audit", "GET")]:
    st, _, b = req(path, {"content-type": "application/json"}, b"{}", method)
    check(f"写/管理接口仍需鉴权 {method} {path}", st == 401, f"status={st}")

# 正常业务没被误伤
for path in ["/healthz", "/zb/api/web/markers", "/zb/api/web/routers",
             "/api/zuobu/config", "/api/public/site", "/h5/", "/graphiql"]:
    st, _, b = req(path)
    check(f"公开面仍可用 {path}", st == 200, f"status={st} len={len(b)}")

# 清理测试上传物
for rel in CREATED:
    p = os.path.join(os.path.dirname(os.path.abspath(__file__)), rel)
    try:
        os.remove(p)
    except OSError:
        pass

print(f"\n=== 结果：{PASS} PASS / {FAIL} FAIL ===")
sys.exit(0 if FAIL == 0 else 1)
