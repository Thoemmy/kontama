import os
import hashlib, json, sys
F = os.environ["E2E_WORK"] + "/images.jsonl"
USED = {"sha256:" + x for x in "aaa1 bbb2 ccc3 ddd4 eee5 fff6 ggg7 hhh8".split()}
rows = [json.loads(l) for l in open(F) if l.strip()]
def save(rs):
    open(F, "w").write("".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rs))
cmd = sys.argv[1]
if cmd == "rm":
    ref = sys.argv[2]
    match = [r for r in rows if r["ID"] == ref or f'{r["Repository"]}:{r["Tag"]}' == ref]
    if not match:
        sys.stderr.write(f"Error response from daemon: No such image: {ref}\n"); sys.exit(1)
    iid = match[0]["ID"]
    tags = [r for r in rows if r["ID"] == iid]
    if ref != iid and len(tags) > 1:
        save([r for r in rows if not (r["ID"] == iid and f'{r["Repository"]}:{r["Tag"]}' == ref)]); print(f"Untagged: {ref}"); sys.exit(0)
    if iid in USED:
        sys.stderr.write(f'Error response from daemon: conflict: unable to remove repository reference "{ref}" (must force) - container is using its referenced image {iid[7:19]}\n'); sys.exit(1)
    save([r for r in rows if r["ID"] != iid]); print(f"Deleted: {iid}")
elif cmd == "id":
    match = [r["ID"] for r in rows if f'{r["Repository"]}:{r["Tag"]}' == sys.argv[2]]
    if not match:
        sys.stderr.write(f"Error: No such image: {sys.argv[2]}\n"); sys.exit(1)
    print(match[0])
elif cmd == "prune":
    if "-a" in sys.argv:
        save([r for r in rows if r["ID"] in USED]); print("Total reclaimed space: 2.124GB")
    else:
        save([r for r in rows if r["Repository"] != "<none>"]); print("Total reclaimed space: 533.5MB")
elif cmd in ("pull", "composepull"):
    # With pull-new in the work folder, a tag that is here gets a new image
    # (enforcement suite); the old image stays, untagged if it has no other tag
    pull_new = os.path.exists(os.environ["E2E_WORK"] + "/pull-new")

    def untag_check(iid):
        if not any(r["ID"] == iid for r in rows):
            rows.append({"ID": iid, "Repository": "<none>", "Tag": "<none>", "Size": "52.1MB", "CreatedAt": "2026-12-01 09:00:00 +0100 CET"})

    def pull(ref):
        repo, tag = ref.rsplit(":", 1) if ":" in ref.split("/")[-1] else (ref, "latest")
        if "missing" in ref:
            sys.stderr.write(f"Error response from daemon: manifest for {ref} not found: manifest unknown\n"); sys.exit(1)
        here = [r for r in rows if r["Repository"] == repo and r["Tag"] == tag]
        if not here:
            rows.insert(0, {"ID": "sha256:" + hashlib.sha256(ref.encode()).hexdigest()[:4], "Repository": repo, "Tag": tag,
                            "Size": "52.1MB", "CreatedAt": "2026-12-06 09:00:00 +0100 CET"})
        elif pull_new:
            new_id = "sha256:" + hashlib.sha256((ref + "#new").encode()).hexdigest()[:4]
            old_id = here[0]["ID"]
            if old_id != new_id:
                here[0]["ID"] = new_id
                rows[:] = [r for r in rows if not (r["ID"] == new_id and r["Repository"] == "<none>")]
                untag_check(old_id)
        save(rows)
        print(f"{ref}")

    if cmd == "pull":
        pull(sys.argv[2])
    else:
        # docker compose pull, in a stack folder: its images, with .env substituted
        import re
        env = {}
        if os.path.exists(".env"):
            for line in open(".env"):
                if "=" in line and not line.startswith("#"):
                    k, v = line.strip().split("=", 1)
                    env[k] = v
        for line in open("compose.yaml"):
            m = re.match(r"\s*image:\s*[\"']?([^\"'\s#]+)", line)
            if m:
                pull(re.sub(r"\$\{(\w+)\}", lambda v: env.get(v.group(1), ""), m.group(1)))
    sys.exit(0)
elif cmd == "tag":
    src, dst = sys.argv[2], sys.argv[3]
    match = [r for r in rows if r["ID"] == src or f'{r["Repository"]}:{r["Tag"]}' == src]
    if not match:
        sys.stderr.write(f"Error response from daemon: No such image: {src}\n"); sys.exit(1)
    iid = match[0]["ID"]
    repo, tag = dst.rsplit(":", 1)
    lost = [r["ID"] for r in rows if r["Repository"] == repo and r["Tag"] == tag]
    rows = [r for r in rows if not (r["Repository"] == repo and r["Tag"] == tag) and not (r["ID"] == iid and r["Repository"] == "<none>")]
    rows.insert(0, {**match[0], "ID": iid, "Repository": repo, "Tag": tag})
    for old in lost:
        if old != iid and not any(r["ID"] == old for r in rows):
            rows.append({**match[0], "ID": old, "Repository": "<none>", "Tag": "<none>"})
    save(rows)
    sys.exit(0)
def image_user(tags):
    # $E2E_WORK/image-users.json: repo:tag -> user, for images that run as root ("")
    try:
        users = json.load(open(os.environ["E2E_WORK"] + "/image-users.json"))
    except (OSError, ValueError):
        users = {}
    for t in tags:
        if t in users:
            return users[t]
    return "www-data"


def describe(ref):
    match = [r for r in rows if r["ID"] == ref or f'{r["Repository"]}:{r["Tag"]}' == ref]
    if not match:
        return None
    iid = match[0]["ID"]
    tags = [f'{r["Repository"]}:{r["Tag"]}' for r in rows if r["ID"] == iid and r["Repository"] != "<none>"]
    units = {"B": 1, "kB": 1e3, "KB": 1e3, "MB": 1e6, "GB": 1e9}
    num = "".join(c for c in match[0]["Size"] if c in "0123456789.")
    size = int(float(num) * units[match[0]["Size"][len(num):]])
    created = match[0]["CreatedAt"][:10] + "T" + match[0]["CreatedAt"][11:19] + "Z"
    steps = [
        ("/bin/sh -c #(nop) ADD file:6a1b2c3d in / ", size * 0.3),
        ("/bin/sh -c #(nop)  CMD [\"bash\"]", 0),
        ("/bin/sh -c apt-get update && apt-get install -y --no-install-recommends ca-certificates curl", size * 0.5),
        ("ENV APP_HOME=/var/www/html", 0),
        ("COPY entrypoint.sh /entrypoint.sh # buildkit", size * 0.2),
        ("", 0),
        ("ENTRYPOINT [\"/entrypoint.sh\"]", 0),
    ]
    if cmd == "history":
        def human(n):
            for u, f in (("GB", 1e9), ("MB", 1e6), ("kB", 1e3)):
                if n >= f:
                    return f"{n / f:.3g}{u}"
            return f"{int(n)}B"
        for i, (step, n) in reversed(list(enumerate(steps))):
            print(json.dumps({"ID": iid if i == len(steps) - 1 else "<missing>", "CreatedBy": step, "CreatedAt": created,
                              "Size": human(n), "Comment": "buildkit.dockerfile.v0" if i > 2 else ""}))
        return True
    else:
        return {
            "Id": iid, "RepoTags": tags,
            "RepoDigests": [t.rsplit(":", 1)[0] + "@sha256:" + hashlib.sha256(iid.encode()).hexdigest() for t in tags[:1]],
            "Created": created, "Author": "", "Architecture": "amd64", "Os": "linux", "Size": size,
            "Config": {"User": image_user(tags), "WorkingDir": "/var/www/html", "Entrypoint": ["/entrypoint.sh"], "Cmd": ["apache2-foreground"],
                       "Env": ["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin", "APP_HOME=/var/www/html"],
                       "ExposedPorts": {"80/tcp": {}}, "Volumes": {"/var/www/html": {}},
                       "Labels": {"org.opencontainers.image.source": "https://example.com/app", "maintainer": "Example"}},
            "RootFS": {"Type": "layers", "Layers": ["sha256:" + c * 64 for c in "123"]},
        }


if cmd == "history":
    if describe(sys.argv[2]) is None:
        sys.stderr.write(f"Error response from daemon: No such image: {sys.argv[2]}\n"); sys.exit(1)
elif cmd == "inspect":
    found = [describe(r) for r in sys.argv[2:]]
    print(json.dumps([f for f in found if f]))
    for r, f in zip(sys.argv[2:], found):
        if not f:
            sys.stderr.write(f"Error response from daemon: No such image: {r}\n")
    sys.exit(0 if all(found) else 1)
