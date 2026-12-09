"""P3.3 验收：文章旧导览栏目归属 + 媒体库音视频 + H5 资讯分组。

  · /api/zb-article-category 网关可 CRUD（后台「文章选栏目」的写口）
  · 建一篇 published 资讯 → 绑定栏目 → /zb/api/web/articleCategoryMapping/{cid}
    返回真实标题与正文（placeholder:false），/zb/api/web/article/{uuid} 可读
  · 上传 mp3 / mp4 → 媒体库 type=audio / type=video，按 type 过滤能查到
  · 清理所有验证数据（文章 / 映射 / 媒体记录 / 上传文件）
"""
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

BASE = "http://127.0.0.1:8088"
out = []
created = {"article": None, "maps": [], "media": [], "files": []}
con = None


def req(path, body=None, token=None, method="GET", raw=None, ctype="application/json"):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    headers = {"Content-Type": ctype}
    if token:
        headers["Authorization"] = "Bearer " + token
    r = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(r, timeout=30) as resp:
            return json.loads(resp.read())
    except urllib.error.HTTPError as e:
        return json.loads(e.read())


def upload(token, name, mime, size):
    b = "----p33boundary"
    pre = ('--%s\r\nContent-Disposition: form-data; name="file"; filename="%s"\r\n'
           'Content-Type: %s\r\n\r\n' % (b, name, mime)).encode()
    raw = pre + b"x" * size + ("\r\n--%s--\r\n" % b).encode()
    return req("/api/upload", token=token, method="POST", raw=raw,
               ctype="multipart/form-data; boundary=" + b)


try:
    tok = req("/api/auth/login", {"username": "owner", "password": "demo1234"},
              method="POST")["data"]["token"]

    # 1) 映射表网关可读
    maps = req("/api/zb-article-category", token=tok)
    out.append("GET /api/zb-article-category: ok=%s total=%s" % (
        maps.get("ok"), maps.get("total", len(maps.get("data") or []))))
    assert maps.get("ok"), "映射表网关不可用"

    cats = req("/api/zb-categories", token=tok)["data"]
    cid = str(cats[0]["id"])
    out.append("选用栏目: id=%s title=%s" % (cid, cats[0].get("title")))

    # 2) 新建已发布资讯 + 绑定栏目
    art = req("/api/articles", {
        "title": "P3.3 验收资讯", "summary": "栏目归属验证", "content": "<p>正文</p>",
        "status": "published", "kind": "post", "tags": "[]", "visibility": "public",
    }, tok, "POST")
    assert art.get("ok"), "文章创建失败: %r" % art
    aid = art["data"]["id"]
    created["article"] = aid
    out.append("新建文章: id=%s kind=%s" % (aid, art["data"].get("kind")))

    m = req("/api/zb-article-category", {
        "articleId": aid, "categoryId": cid, "orderNum": 0,
    }, tok, "POST")
    out.append("写入映射: ok=%s id=%s articleId=%s" % (
        m.get("ok"), (m.get("data") or {}).get("id"), (m.get("data") or {}).get("articleId")))
    assert m.get("ok"), "映射写入失败: %r" % m
    created["maps"].append(m["data"]["id"])
    assert str(m["data"].get("articleId")) == aid, "articleId 回读不一致（uuid 被吞？）"

    # 3) H5 契约：栏目 → 真实文章；详情 → 真实正文
    time.sleep(3.2)  # dataset() 3 秒缓存
    listing = req("/zb/api/web/articleCategoryMapping/" + cid)
    hit = next((x for x in listing if str(x.get("id")) == aid), None)
    out.append("H5 栏目列表命中: %s" % bool(hit))
    if hit:
        out.append("  title=%r placeholder=%s content=%r" % (
            hit.get("title"), hit.get("placeholder"), hit.get("content")))
    assert hit and hit.get("placeholder") is False, "H5 仍显示占位文章"
    assert hit.get("title") == "P3.3 验收资讯", "H5 标题不是后台新写的"

    detail = req("/zb/api/web/article/" + aid)
    out.append("H5 详情: title=%r placeholder=%s" % (
        detail.get("title"), detail.get("placeholder")))
    assert detail.get("title") == "P3.3 验收资讯", "uuid 详情页没读到真实文章"

    # 4) 媒体库音视频：上传 → 记录 → 按 type 过滤
    for name, mime, expect in [("p33-demo.mp3", "audio/mpeg", "audio"),
                               ("p33-demo.mp4", "video/mp4", "video")]:
        up = upload(tok, name, mime, 2048)
        item = up["data"]["items"][0]
        created["files"].append(item["url"])
        rec = req("/api/media", {
            "name": "P3.3 " + expect, "type": item["type"], "sizeKb": item["sizeKb"],
            "url": item["url"], "thumbnail": item.get("thumbnail"), "large": item.get("large"),
        }, tok, "POST")
        assert rec.get("ok"), "媒体记录写入失败: %r" % rec
        created["media"].append(rec["data"]["id"])
        filtered = req("/api/media?type=" + expect, token=tok)["data"]
        found = any(str(x.get("id")) == str(rec["data"]["id"]) for x in filtered)
        out.append("媒体库 %-5s: 上传 type=%s 记录 id=%s 过滤命中=%s" % (
            expect, item["type"], rec["data"]["id"], found))
        assert item["type"] == expect and found, "媒体库分类/筛选失败"

    out.append("ALL CHECKS PASSED")
except Exception as e:
    import traceback
    out.append("FAILED: %r" % (e,))
    out.append(traceback.format_exc(limit=3))
finally:
    try:
        tok = req("/api/auth/login", {"username": "owner", "password": "demo1234"},
                  method="POST")["data"]["token"]
        for mid in created["media"]:
            req("/api/media/" + mid, token=tok, method="DELETE")
        for mid in created["maps"]:
            req("/api/zb-article-category/" + mid, token=tok, method="DELETE")
        if created["article"]:
            req("/api/articles/" + created["article"], token=tok, method="DELETE")
    except Exception:
        pass
    try:
        con = sqlite3.connect(os.path.join(HERE, "cms.db"))
        con.execute("DELETE FROM zb_article_category WHERE article_id IN "
                    "(SELECT article_id FROM zb_article_category WHERE article_id LIKE 'p33-%')")
        con.execute("DELETE FROM articles WHERE title = 'P3.3 验收资讯'")
        con.execute("DELETE FROM media_items WHERE name LIKE 'P3.3 %'")
        con.execute("DELETE FROM zb_article_category WHERE id LIKE 'p33-%'")
        con.commit()
        con.close()
    except Exception:
        pass
    for url in created["files"]:
        try:
            os.remove(os.path.join(HERE, "uploads", url.rstrip("/").split("/")[-1]))
        except OSError:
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
