import json, os, subprocess, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)
env = os.environ.copy()
env["TURSO_LOCAL_DB"] = os.path.join(HERE, "cms.db")
p1 = subprocess.Popen([sys.executable, "-u", "turso_local.py"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(3)
p2 = subprocess.Popen([os.path.join(HERE, "target", "debug", "cms-server.exe")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(9)


def call(path, data=None, token=None, method=None):
    req = urllib.request.Request("http://127.0.0.1:8088" + path, method=method or ("POST" if data else "GET"))
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    body = json.dumps(data).encode() if data else None
    with urllib.request.urlopen(req, body, timeout=15) as r:
        return json.loads(r.read())


try:
    tok = call("/api/auth/login", {"username": "owner", "password": "demo1234"})["data"]["token"]
    res = call("/api/articles?page=1&pageSize=3&kind=marker", token=tok)
    rows = res["data"]
    print("rows:", len(rows), "total:", res.get("total"))
    r = rows[0]
    print("keys:", sorted(r.keys()))
    for k in ("title", "kind", "extJson", "ext_json", "gallery", "sortOrder", "isHome", "homeSlot", "featuredImage"):
        v = r.get(k)
        print(f"  {k} = {str(v)[:110]}")
finally:
    for p in (p2, p1):
        p.terminate()
    time.sleep(1)
    for p in (p2, p1):
        p.kill()
