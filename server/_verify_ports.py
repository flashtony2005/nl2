#!/usr/bin/env python3
"""Rust 双端口托管前端产物 —— 端到端回归（2026-11-07）。

背景：5188 原为 vite dev（node，约 237 MB 常驻），现改为 cms-server 的
第二个 listener；8088 与 5188 由同一个 Rust 进程伺服同一份 web/dist + /api。
本脚本只做只读验证，不改数据。

用法：python _verify_ports.py [primary_port] [extra_port]
      默认 8088 5188。退出码 0 = 全绿。
"""
import json
import re
import sys
import urllib.error
import urllib.request

P1 = sys.argv[1] if len(sys.argv) > 1 else "8088"
P2 = sys.argv[2] if len(sys.argv) > 2 else "5188"
OP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
PASS = FAIL = 0


def check(label, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  PASS  {label}" + (f"  [{detail}]" if detail else ""))
    else:
        FAIL += 1
        print(f"  FAIL  {label}" + (f"  [{detail}]" if detail else ""))


def get(port, path):
    url = f"http://127.0.0.1:{port}{path}"
    req = urllib.request.Request(url)
    try:
        with OP.open(req, timeout=10) as r:
            return r.status, {k.lower(): v for k, v in r.headers.items()}, r.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()
    except Exception as e:
        return -1, {}, str(e).encode()


cache = {}


def probe(port, path):
    key = (port, path)
    if key not in cache:
        cache[key] = get(port, path)
    return cache[key]


def as_json(raw):
    try:
        return json.loads(raw.decode("utf-8"))
    except Exception:
        return None


for port in (P1, P2):
    print(f"\n=== :{port} ===")
    st, h, b = probe(port, "/healthz")
    hz = as_json(b)
    # /healthz 走 ApiResult 统一封装：{"ok":true,"data":{"service":...}}
    payload = hz.get("data", hz) if isinstance(hz, dict) else {}
    check("healthz 由 Rust 返回（非 vite 代理）",
          st == 200 and isinstance(payload, dict)
          and payload.get("service") == "cms-server",
          f"status={st} body={b[:70]!r}")

    st, h, b = probe(port, "/")
    html = b.decode("utf-8", "ignore")
    check("根路径返回构建后的 SPA 入口",
          st == 200 and 'id="root"' in html and "text/html" in h.get("content-type", ""),
          f"status={st} len={len(b)}")
    check("入口无 vite dev 注入痕迹",
          all(x not in html for x in ("/@vite/client", "@react-refresh", "__vite__")),
          "无 HMR 客户端脚本")
    check("全局安全头齐全（Rust 中间件）",
          h.get("x-content-type-options") == "nosniff"
          and h.get("x-frame-options") == "SAMEORIGIN",
          f"nosniff={h.get('x-content-type-options')} frame={h.get('x-frame-options')}")

    st, h, b = probe(port, "/zuobu/content")
    check("SPA history 回退可用",
          st == 200 and b'id="root"' in b, f"status={st} len={len(b)}")

    st, h, b = probe(port, "/assets/__missing__.js")
    check("缺失资源型路径返回 404（不冒充 JS）", st == 404, f"status={st}")

    assets = re.findall(r'(?:src|href)="(/assets/[^"]+)"', html)
    js = next((a for a in assets if a.endswith(".js")), "")
    css = next((a for a in assets if a.endswith(".css")), "")
    if js:
        st, h, b = probe(port, js)
        check("主 JS 资源可取且 MIME 正确",
              st == 200 and "javascript" in h.get("content-type", ""),
              f"status={st} ct={h.get('content-type')} len={len(b)}")
    else:
        check("主 JS 资源可取且 MIME 正确", False, "index.html 未解析到 JS")
    if css:
        st, h, b = probe(port, css)
        check("主 CSS 资源可取且 MIME 正确",
              st == 200 and "text/css" in h.get("content-type", ""),
              f"status={st} ct={h.get('content-type')} len={len(b)}")
    else:
        check("主 CSS 资源可取且 MIME 正确", False, "index.html 未解析到 CSS")

    st, h, b = probe(port, "/api/zuobu/config")
    cfg = as_json(b)
    check("公开配置接口可用", st == 200 and cfg is not None, f"status={st} len={len(b)}")

    st, h, b = probe(port, "/zb/api/web/markers")
    mk = as_json(b)
    check("H5 数据契约可用", st == 200 and isinstance(mk, list) and len(mk) > 0,
          f"status={st} count={len(mk) if isinstance(mk, list) else 'n/a'}")

    st, h, b = probe(port, "/h5/")
    check("H5 移动版静态资源可用", st == 200 and len(b) > 100, f"status={st} len={len(b)}")

    st, h, b = probe(port, "/api/articles")
    check("未鉴权写/读后台接口仍被拒绝", st in (401, 403), f"status={st}")

    if isinstance(mk, list) and mk:
        photo = next((m.get("photo") for m in mk if m.get("photo")), "")
        if photo:
            st, h, b = probe(port, "/file/api/download/" + photo)
            check("合法素材路径仍可读取",
                  st == 200 and h.get("content-type", "").startswith("image/"),
                  f"status={st} ct={h.get('content-type')}")

print("\n=== 双端口同源一致性 ===")
a = probe(P1, "/")
b2 = probe(P2, "/")
check("两端口 SPA 入口字节完全一致", a[0] == b2[0] == 200 and a[2] == b2[2],
      f"len {len(a[2])} / {len(b2[2])}")
m1, m2 = probe(P1, "/zb/api/web/markers"), probe(P2, "/zb/api/web/markers")
check("两端口 H5 契约字节完全一致", m1[2] == m2[2], f"len {len(m1[2])} / {len(m2[2])}")
c1, c2 = probe(P1, "/api/zuobu/config"), probe(P2, "/api/zuobu/config")
check("两端口配置接口字节完全一致", c1[2] == c2[2], f"len {len(c1[2])} / {len(c2[2])}")

print(f"\n结果: {PASS} passed, {FAIL} failed")
sys.exit(0 if FAIL == 0 else 1)
