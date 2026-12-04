"""GET-only JotForm export. Prints counts and hashes only, never submission content.
Usage: python -I export_jotform.py <env_path> <form_id> <out_dir>
Files are written encrypted with Windows DPAPI (current user); no plaintext touches disk.
"""
import sys, json, csv, io, hashlib, ctypes, urllib.request, urllib.error, os, datetime
from ctypes import wintypes

env_path, form_id, out_dir = sys.argv[1:4]

key = None
for line in open(env_path, encoding="utf-8"):
    if line.strip().startswith("JOTFORM_API_KEY"):
        key = line.split("=", 1)[1].strip().strip('"').strip("'")
assert key, "JOTFORM_API_KEY missing"

BASE = "https://api.jotform.com"

def get(path):
    req = urllib.request.Request(BASE + path, headers={"APIKEY": key})
    with urllib.request.urlopen(req, timeout=60) as r:  # GET only
        return json.load(r)

class BLOB(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

def dpapi(data: bytes) -> bytes:
    inb = BLOB(len(data), ctypes.cast(ctypes.create_string_buffer(data, len(data)), ctypes.POINTER(ctypes.c_char)))
    outb = BLOB()
    if not ctypes.windll.crypt32.CryptProtectData(ctypes.byref(inb), None, None, None, None, 0, ctypes.byref(outb)):
        raise OSError("CryptProtectData failed")
    res = ctypes.string_at(outb.pbData, outb.cbData)
    ctypes.windll.kernel32.LocalFree(outb.pbData)
    return res

form = get(f"/form/{form_id}")["content"]
account_count = int(form["count"])
questions = get(f"/form/{form_id}/questions")["content"]
qmeta = {qid: {"name": q.get("name"), "type": q.get("type"), "text": q.get("text")} for qid, q in questions.items()}

rows, offset, limit = [], 0, 100
while True:
    page = get(f"/form/{form_id}/submissions?limit={limit}&offset={offset}&orderby=created_at")["content"]
    rows.extend(page)
    if len(page) < limit:
        break
    offset += limit

ids = [r["id"] for r in rows]
assert len(ids) == len(set(ids)), "duplicate submission ids"

export = {"form_id": form_id, "exported_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
          "questions": qmeta, "submissions": rows}
json_bytes = json.dumps(export, ensure_ascii=False, indent=1).encode("utf-8")

qids = sorted(qmeta, key=int)
buf = io.StringIO()
w = csv.writer(buf)
w.writerow(["id", "created_at", "updated_at", "status", "ip", "new"] + [qmeta[q]["name"] or q for q in qids])
for r in rows:
    ans = r.get("answers", {})
    w.writerow([r["id"], r.get("created_at"), r.get("updated_at"), r.get("status"), r.get("ip"), r.get("new")]
               + [ans.get(q, {}).get("answer", "") if isinstance(ans.get(q, {}).get("answer", ""), str) else json.dumps(ans.get(q, {}).get("answer"))
                  for q in qids])
csv_bytes = buf.getvalue().encode("utf-8")

os.makedirs(out_dir, exist_ok=True)
stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
report = {}
for name, data in ((f"jotform_{form_id}_{stamp}.json", json_bytes), (f"jotform_{form_id}_{stamp}.csv", csv_bytes)):
    enc = dpapi(data)
    p = os.path.join(out_dir, name + ".dpapi")
    open(p, "wb").write(enc)
    report[name] = {"plaintext_sha256": hashlib.sha256(data).hexdigest(), "encrypted_sha256": hashlib.sha256(enc).hexdigest(), "bytes_encrypted": len(enc)}

nonempty = {qmeta[q]["name"]: sum(1 for r in rows if str(r.get("answers", {}).get(q, {}).get("answer", "")).strip()) for q in qids
            if qmeta[q]["type"] not in ("control_head", "control_button")}
print("account_count:", account_count, "| exported_rows:", len(rows), "| match:", account_count == len(rows))
print("statuses:", {s: sum(1 for r in rows if r.get("status") == s) for s in {r.get("status") for r in rows}})
print("date range (created_at):", min(r["created_at"] for r in rows), "->", max(r["created_at"] for r in rows))
print("non-empty counts per field:", nonempty)
print(json.dumps(report, indent=1))
