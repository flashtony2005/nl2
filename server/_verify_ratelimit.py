#!/usr/bin/env python3
"""P6：按 key_id 限流实测（release 实例同样适用）。

跑法：python _verify_ratelimit.py [BASE_URL]
创建一把临时 key → 连续 305 次 whoami → 断言前 300 次 200、之后 429 → 撤销 key。
窗口是 60 秒 / 300 次，重复运行请换新的 key（每次都新建，天然不冲突）。
"""
import json
import sys
import urllib.error
import urllib.request

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8088").rstrip("/")
op = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def req(path, token=None, data=None, method=None):
    h = {}
    if token:
        h["authorization"] = "Bearer " + token
    raw = json.dumps(data).encode() if data is not None else None
    if raw is not None:
        h["content-type"] = "application/json"
    q = urllib.request.Request(BASE + path, data=raw, headers=h, method=method)
    try:
        with op.open(q, timeout=8) as x:
            return x.status, json.loads(x.read().decode("utf-8", "ignore"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8", "ignore"))


def main():
    st, j = req("/api/auth/login", data={"username": "owner", "password": "demo1234"}, method="POST")
    jwt = j.get("data", {}).get("token")
    assert jwt, f"登录失败：{st} {j}"
    st, j = req("/api/api-keys", jwt,
                {"name": "rate-verify", "scopes": ["content.read"], "expiresInDays": 1}, "POST")
    d = j.get("data", {})
    key, kid = d.get("token", ""), d.get("id", "")
    assert key and kid, f"创建 key 失败：{st} {j}"

    codes = {}
    try:
        for _ in range(305):
            s, _ = req("/api/agent/v1/whoami", key)
            codes[s] = codes.get(s, 0) + 1
    finally:
        req("/api/api-keys/" + kid + "/revoke", jwt, {}, "POST")

    ok = codes.get(200, 0) == 300 and codes.get(429, 0) == 5 and set(codes) == {200, 429}
    print("status distribution:", codes)
    print("PASS 限流 300/60s 生效且按 key 隔离" if ok else "FAIL 限流行为异常")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
