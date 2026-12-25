# Containers without a stack for the fake docker: ps lines, container
# inspect, start, stop, restart, rm and logs. State in containers.json.
import json, os, sys, time

W = os.environ["E2E_WORK"]
FILE = W + "/containers.json"
SECRET = "S3cretFromEnv"


def make(name, image, image_id, state="running", **more):
    return {"id": (name.encode().hex() * 8)[:64], "name": name, "image": image, "image_id": image_id, "state": state, "health": "", "labels": {}, "env": ["TOKEN=" + SECRET],
            "ports": {}, "volumes": [], "rm": False, **more}


def seed():
    return [
        make("portainer", "portainer/portainer-ce", "sha256:hhh8", ports={"9000/tcp": [("0.0.0.0", "9000"), ("::", "9000")]}, volumes=["portainer_data"]),
        make("whoami", "traefik/whoami:v1", "sha256:ggg7", health="healthy", ports={"80/tcp": [("127.0.0.1", "8088")]}, volumes=["ab" * 32, "named-data"]),
        make("old-import", "localhost:5055/nginx:alpine", "sha256:ddd4", state="exited"),
        make("one-shot", "busybox:stable", "sha256:ggg7", rm=True, volumes=["cd" * 32]),
        make("kontama-self", "ghcr.io/thoemmy/kontama:2", "sha256:ggg7"),
        make("some-agent", "ghcr.io/thoemmy/kontama-agent:2", "sha256:ggg7", env=["KONTAMA_CONTROL_URL=https://kontama.example.com"]),
        make("trivy-run", "aquasec/trivy:0.77.0", "sha256:ggg7", labels={"kontama.tool": ""}),
        make("nextcloud-app-1", "nextcloud:29-apache", "sha256:aaa1", labels={"com.docker.compose.project": "nextcloud"}),
    ]


try:
    with open(FILE) as f:
        containers = json.load(f)
except FileNotFoundError:
    containers = seed()


def save():
    with open(FILE, "w") as f:
        json.dump(containers, f)


def find(ref):
    return next((c for c in containers if ref in (c["name"], c["id"])), None)


command, args = sys.argv[1], sys.argv[2:]
if command == "ps":
    # portainer and nextcloud are in the fake docker's own list
    for c in containers:
        if c["name"] in ("portainer", "nextcloud-app-1"):
            continue
        print(json.dumps({"Names": c["name"], "Image": c["image"], "State": c["state"], "Status": "Up 2 hours" if c["state"] == "running" else "Exited (0) 2 hours ago",
                          "Labels": ",".join(f"{k}={v}" for k, v in c["labels"].items())}))
elif command == "inspect":
    out, missing = [], False
    for ref in args:
        c = find(ref)
        if not c:
            print(f"Error response from daemon: No such container: {ref}", file=sys.stderr)
            missing = True
            continue
        bindings = {p: [{"HostIp": ip, "HostPort": port} for ip, port in list_] for p, list_ in c["ports"].items()}
        out.append({"Id": c["id"], "Name": "/" + c["name"], "Image": c["image_id"],
                    "Config": {"Image": c["image"], "Env": c["env"], "Labels": c["labels"]},
                    "HostConfig": {"AutoRemove": c["rm"], "PortBindings": bindings},
                    "NetworkSettings": {"Ports": bindings if c["state"] == "running" else {}},
                    "State": {"Status": c["state"], **({"Health": {"Status": c["health"]}} if c["health"] else {})},
                    "Mounts": [{"Type": "volume", "Name": v} for v in c["volumes"]]})
    print(json.dumps(out))
    sys.exit(1 if missing else 0)
elif command == "logs":
    c = find(args[-1])
    stamp = lambda: time.strftime("%Y-%m-%dT%H:%M:%S.000000000Z", time.gmtime())
    print(f"{stamp()} {c['name']} is listening", flush=True)
    print(f"{stamp()} a | b ERROR could not reach the database", flush=True)
    while c["state"] == "running" and "--follow" in args:
        time.sleep(1)
        print(f"{stamp()} tick", flush=True)
else:
    c = find(args[-1])
    with open(W + "/container-calls.log", "a") as f:
        f.write(f"{command} {' '.join(args[:-1] + [c['name'] if c else args[-1]])}\n")
    if not c:
        print(f"Error response from daemon: No such container: {args[-1]}", file=sys.stderr)
        sys.exit(1)
    if command == "rm" and c["state"] == "running":
        print("Error response from daemon: cannot remove container: container is running", file=sys.stderr)
        sys.exit(1)
    if command == "rm" or (command == "stop" and c["rm"]):
        containers.remove(c)
    else:
        c["state"] = "exited" if command == "stop" else "running"
    save()
    print(args[-1])
