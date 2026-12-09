"""P3 后端验证：起 turso + cms-server，验证统一内容模型投影结果，然后收尾。"""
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
    ms = get("/zb/api/web/markers")
    out.append(f"markers={len(ms)}")
    with_audio = [m for m in ms if m.get("hasAudio")]
    valid = [m for m in ms if m.get("validCoord")]
    out.append(f"有音频={len(with_audio)}  有有效坐标={len(valid)}")
    m0 = ms[0]
    out.append("样例: " + json.dumps({
        "name": m0.get("name"), "lat": m0.get("lat"), "lng": m0.get("lng"),
        "audioCnUrl": m0.get("audioCnUrl"), "explainCn": m0.get("explainCn"),
        "descCn_len": len(m0.get("descCn") or ""), "channelName": m0.get("channelName"),
        "thumb256": m0.get("thumb256"),
    }, ensure_ascii=False)[:400])
    if with_audio:
        a = with_audio[0]
        out.append("带音频样例: " + json.dumps({
            "name": a.get("name"), "audioCnUrl": a.get("audioCnUrl"),
            "explainCn_len": len(a.get("explainCn") or ""),
            "descCn_len": len(a.get("descCn") or ""),
        }, ensure_ascii=False))

    rs = get("/zb/api/web/routers")
    out.append("routes=" + str(len(rs)))
    for r in rs:
        out.append("  线路 %s markerList=%d polyline=%d" % (
            r.get("name"), len(r.get("markerList") or ""), len(r.get("polyline") or "")))

    ch = get("/zb/api/web/channels")
    out.append(f"channels={len(ch)}")

    arts = get("/zb/api/web/articles")
    out.append(f"article_categories={len(arts)}")

    h = get("/zb/api/web/health")
    out.append("health=" + json.dumps(h, ensure_ascii=False)[:200])
except Exception as e:
    out.append("FAILED: %r" % (e,))
finally:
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
