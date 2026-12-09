"""P3.0 上传地实验收：mp3 / 40MB mp4 真能进得来，且 H5 契约读得到音频。

覆盖分析计划的验收条款：
  · curl 传一个 40MB mp4 返回 {"type":"video"}
  · 传 mp3 返回 {"type":"audio"}
  · 讲解音频字段：后台写入 ext_json.audioCn → /zb/api/web/markers 输出
    audioCn / audioCnUrl / explainCnUrl / hasAudio（旧 explain_cn 仍回退）
  · 分级限额：音频 50MB / 图片 20MB 边界（用配置临时改小来测，避免制造巨量数据）

上传产生的临时文件会全部删掉，DB 里的验证内容行也会回滚。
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
created_files = []
test_id = None
con = None


def get(path):
    with urllib.request.urlopen(BASE + path, timeout=25) as r:
        return json.loads(r.read())


def call(path, body=None, token=None, method="POST", raw=None, ctype="application/json"):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    headers = {"Content-Type": ctype}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        return json.loads(e.read())


def upload(token, name, mime, size):
    b = "----p30boundary"
    pre = ('--%s\r\nContent-Disposition: form-data; name="file"; filename="%s"\r\n'
           'Content-Type: %s\r\n\r\n' % (b, name, mime)).encode()
    raw = pre + b"x" * size + ("\r\n--%s--\r\n" % b).encode()
    return call("/api/upload", token=token, raw=raw,
                ctype="multipart/form-data; boundary=" + b)


try:
    tok = call("/api/auth/login", {"username": "owner", "password": "demo1234"})["data"]["token"]

    # 1) mp3 → audio
    r_mp3 = upload(tok, "p30-demo.mp3", "audio/mpeg", 1024 * 512)
    item = (r_mp3.get("data") or {}).get("items", [{}])[0]
    out.append("mp3 上传: type=%s url=%s sizeKb=%s ext=%s" % (
        item.get("type"), item.get("url"), item.get("sizeKb"),
        (item.get("url") or "").rsplit(".", 1)[-1]))
    assert r_mp3.get("ok") and item.get("type") == "audio", "mp3 未被识别为 audio"
    assert (item.get("url") or "").endswith(".mp3"), "mp3 扩展名丢失"
    mp3_url = item["url"]
    created_files.append(mp3_url)

    # 2) 40MB mp4 → video（验收条款里的原尺寸）
    big = 40 * 1024 * 1024
    t0 = time.time()
    r_mp4 = upload(tok, "p30-demo.mp4", "video/mp4", big)
    item4 = (r_mp4.get("data") or {}).get("items", [{}])[0]
    out.append("40MB mp4 上传: type=%s sizeKb=%s 耗时=%.1fs" % (
        item4.get("type"), item4.get("sizeKb"), time.time() - t0))
    assert r_mp4.get("ok") and item4.get("type") == "video", "40MB mp4 未通过"
    assert (item4.get("url") or "").endswith(".mp4"), "mp4 扩展名丢失"
    created_files.append(item4["url"])

    # 3) 分级限额边界：临时把 audio 改到 1KB，1MB mp3 必须被拒，然后恢复
    cfg = get("/api/zuobu/config")["data"]["upload"]
    cfg["limits"]["audio"] = 1024
    call("/api/zuobu/config", {"upload": cfg}, tok, "PUT")
    rejected = upload(tok, "p30-over.mp3", "audio/mpeg", 2048)
    out.append("audio 限额 1KB 时上传 2KB: " + json.dumps(rejected, ensure_ascii=False)[:160])
    assert not rejected.get("ok") and "超过" in rejected.get("error", ""), "分级限额未生效"
    call("/api/zuobu/config/upload", token=tok, method="DELETE")
    out.append("已恢复默认 upload 配置")

    # 4) H5 契约：往一个测试景点写 audioCn，检查兼容层投影
    con = sqlite3.connect(os.path.join(HERE, "cms.db"))
    test_id = "p30-verify-marker"
    now = "2026-11-06T00:00:00.000Z"
    ext = {
        "lat": 22.5026, "lng": 113.5514, "channelId": None,
        "audioCn": mp3_url, "audioEn": "", "validCoord": True,
    }
    con.execute("DELETE FROM articles WHERE id = ?", (test_id,))
    con.execute(
        "INSERT INTO articles (id,tenant_id,title,summary,content,status,author,tags,slug,"
        " kind,ext_json,gallery,sort_order,is_home,home_slot,visibility,locale,created_at,updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (test_id, "t_demo", "P3.0 验收景点", "", "", "published", "zuobu", "[]", "",
         "marker", json.dumps(ext), "[]", 9999, 0, "", "public", "zh", now, now),
    )
    con.commit()
    # dataset() 有 3 秒 TTL 缓存，等一个窗口再读
    time.sleep(3.2)
    markers = get("/zb/api/web/markers")
    hit = next((m for m in markers if m.get("name") == "P3.0 验收景点"), None)
    out.append("H5 markers 命中新景点: %s" % bool(hit))
    if hit:
        out.append("  音频字段: hasAudio=%s audioCnUrl=%s explainCnUrl=%s audioCn=%s" % (
            hit.get("hasAudio"), hit.get("audioCnUrl"), hit.get("explainCnUrl"), hit.get("audioCn")))
        out.append("  讲解正文（应为空）: explainCn=%r" % hit.get("explainCn"))
    assert hit, "新建景点 3 秒内未出现在 H5 契约"
    assert hit.get("hasAudio") is True and hit.get("audioCnUrl") == mp3_url, "audioCn 未投影"
    assert hit.get("explainCnUrl") == mp3_url, "旧契约 explainCnUrl 未兼容"
    assert not hit.get("explainCn"), "音频 URL 被当成讲解正文输出（一列两用的老坑）"

    # 5) 历史数据回退：audio_cn 为空、explain_cn 是 mp3 路径时仍要当音频
    con.execute(
        "UPDATE articles SET ext_json = ? WHERE id = ?",
        (json.dumps({"lat": 22.5026, "lng": 113.5514, "audioCn": "",
                     "audioEn": "", "explainCn": "/Upload/Music/legacy.mp3"}), test_id),
    )
    con.commit()
    time.sleep(3.2)
    hit2 = next((m for m in get("/zb/api/web/markers") if m.get("name") == "P3.0 验收景点"), None)
    out.append("旧数据回退: hasAudio=%s explainCnUrl=%s explainCn=%r" % (
        hit2 and hit2.get("hasAudio"), hit2 and hit2.get("explainCnUrl"),
        hit2 and hit2.get("explainCn")))
    assert hit2 and hit2.get("hasAudio") is True, "旧列回退没识别出音频"
    assert "legacy.mp3" in (hit2.get("explainCnUrl") or ""), "旧列音频 URL 未投影"
    assert not hit2.get("explainCn"), "历史音频路径被当正文输出"

    out.append("ALL CHECKS PASSED")
except Exception as e:
    import traceback
    out.append("FAILED: %r" % (e,))
    out.append(traceback.format_exc(limit=3))
finally:
    if con:
        try:
            con.execute("DELETE FROM articles WHERE id = ?", (test_id or "p30-verify-marker",))
            con.commit()
            con.close()
        except Exception:
            pass
    else:
        try:
            con = sqlite3.connect(os.path.join(HERE, "cms.db"))
            con.execute("DELETE FROM articles WHERE id = 'p30-verify-marker'")
            con.commit()
            con.close()
        except Exception:
            pass
    for url in created_files:
        try:
            os.remove(os.path.join(HERE, "uploads", url.rstrip("/").split("/")[-1]))
        except OSError:
            pass
    try:
        tok = call("/api/auth/login", {"username": "owner", "password": "demo1234"})["data"]["token"]
        call("/api/zuobu/config/upload", token=tok, method="DELETE")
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
