#!/usr/bin/env python3
"""Ayonix FRS: the package's saved images, made smaller (zstd layers).

docker save writes each image's layers gzip-compressed. Recompressed with
zstd they are about a third smaller, which lets the whole package fit in the
Windows setup program (NSIS holds at most 2 GB), and Docker loads zstd
layers as it loads gzip ones, faster: the containerd image store and the
classic one both read them.

  repack-images.py DIR [--level 19]

DIR is what docker save wrote, unpacked (oci-layout, index.json,
manifest.json, blobs/sha256/...). It is changed in place.

What changes: each layer's blob, and the manifests and indexes that name the
layers (their digests). What does not: each layer's content, checked here
against the image's config (its diff ID), and so each image's ID. Build
attestations, and the other platforms' entries in multi-platform indexes
(docker save leaves out their blobs), are dropped: a customer server loads
one platform.

Needs the zstd program.
"""
import argparse
import concurrent.futures
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zlib

OCI_INDEX = "application/vnd.oci.image.index.v1+json"
OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json"
OCI_CONFIG = "application/vnd.oci.image.config.v1+json"
OCI_ZSTD = "application/vnd.oci.image.layer.v1.tar+zstd"
DOCKER_LIST = "application/vnd.docker.distribution.manifest.list.v2+json"
DOCKER_MANIFEST = "application/vnd.docker.distribution.manifest.v2+json"
DOCKER_CONFIG = "application/vnd.docker.container.image.v1+json"
INDEXES = {OCI_INDEX, DOCKER_LIST}
MANIFESTS = {OCI_MANIFEST, DOCKER_MANIFEST}
CONFIGS = {OCI_CONFIG, DOCKER_CONFIG}
# The layers this rewrites; any other kind stops it (nothing half done is packaged).
LAYERS = {
    "application/vnd.oci.image.layer.v1.tar+gzip",
    "application/vnd.oci.image.layer.v1.tar",
    "application/vnd.oci.image.layer.v1.tar+zstd",
    "application/vnd.docker.image.rootfs.diff.tar.gzip",
    "application/vnd.docker.image.rootfs.diff.tar",
}
CHUNK = 1 << 20


class Fail(Exception):
    pass


class Layout:
    def __init__(self, root):
        self.root = root
        self.written = set()

    def path(self, digest):
        algo, _, hexpart = digest.partition(":")
        if algo != "sha256" or len(hexpart) != 64 or not all(c in "0123456789abcdef" for c in hexpart):
            raise Fail(f"not a sha256 digest: {digest!r}")
        return os.path.join(self.root, "blobs", "sha256", hexpart)

    def has(self, digest):
        return os.path.isfile(self.path(digest))

    def json(self, digest):
        with open(self.path(digest), "rb") as f:
            return json.loads(f.read())

    def put_json(self, value):
        data = json.dumps(value, separators=(",", ":")).encode()
        digest = "sha256:" + hashlib.sha256(data).hexdigest()
        path = self.path(digest)
        if not os.path.exists(path):
            with open(path, "wb") as f:
                f.write(data)
        self.written.add(digest)
        return digest, len(data)


def is_attestation(desc):
    if desc.get("annotations", {}).get("vnd.docker.reference.type") == "attestation-manifest":
        return True
    platform = desc.get("platform") or {}
    return platform.get("os") == "unknown" or platform.get("architecture") == "unknown"


def kept_children(layout, index):
    """The entries of an index this keeps: present, and not an attestation."""
    return [d for d in index.get("manifests", []) if not is_attestation(d) and layout.has(d["digest"])]


def collect(layout, desc, layers, seen):
    """Every layer reachable from desc, by digest: {digest: media type}."""
    if desc["digest"] in seen:
        return
    seen.add(desc["digest"])
    kind = desc.get("mediaType")
    if kind in INDEXES:
        children = kept_children(layout, layout.json(desc["digest"]))
        if not children:
            raise Fail(f"the index {desc['digest']} has no platform manifest in the archive")
        for child in children:
            collect(layout, child, layers, seen)
    elif kind in MANIFESTS:
        manifest = layout.json(desc["digest"])
        if manifest.get("config", {}).get("mediaType") not in CONFIGS:
            raise Fail(f"{desc['digest']}: an image config of an unknown kind: {manifest.get('config', {}).get('mediaType')}")
        for layer in manifest.get("layers", []):
            if layer.get("mediaType") not in LAYERS:
                raise Fail(f"{desc['digest']}: a layer of a kind this does not rewrite: {layer.get('mediaType')}")
            if not layout.has(layer["digest"]):
                raise Fail(f"{desc['digest']}: its layer {layer['digest']} is not in the archive")
            layers[layer["digest"]] = layer["mediaType"]
    else:
        raise Fail(f"{desc['digest']}: neither an index nor a manifest: {kind}")


def recompress(layout, digest, level, threads):
    """The layer as zstd: (its new digest, its size, its content's digest)."""
    source = layout.path(digest)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(source), prefix=".repack-")
    os.close(fd)
    content = hashlib.sha256()
    zstd = subprocess.Popen(
        ["zstd", f"-{level}", f"-T{threads}", "-q", "-f", "-o", tmp],
        stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        with open(source, "rb") as f:
            head = f.read(2)
            f.seek(0)
            if head == b"\x1f\x8b":
                # gzip, perhaps several members back to back.
                inflate = zlib.decompressobj(16 + zlib.MAX_WBITS)
                while True:
                    chunk = f.read(CHUNK)
                    if not chunk:
                        break
                    while chunk:
                        data = inflate.decompress(chunk)
                        content.update(data)
                        zstd.stdin.write(data)
                        if inflate.eof:
                            chunk = inflate.unused_data
                            inflate = zlib.decompressobj(16 + zlib.MAX_WBITS)
                        else:
                            chunk = b""
                data = inflate.flush()
                content.update(data)
                zstd.stdin.write(data)
            elif head == b"\x28\xb5":
                # zstd already: its content goes through zstd -d.
                unzstd = subprocess.Popen(["zstd", "-d", "-q", "-c", source], stdout=subprocess.PIPE)
                for data in iter(lambda: unzstd.stdout.read(CHUNK), b""):
                    content.update(data)
                    zstd.stdin.write(data)
                if unzstd.wait() != 0:
                    raise Fail(f"{digest} does not decompress")
            else:
                while True:
                    data = f.read(CHUNK)
                    if not data:
                        break
                    content.update(data)
                    zstd.stdin.write(data)
        zstd.stdin.close()
        if zstd.wait() != 0:
            raise Fail(f"zstd failed on {digest}: {zstd.stderr.read().decode(errors='replace').strip()}")
        test = subprocess.run(["zstd", "-t", "-q", tmp], capture_output=True)
        if test.returncode != 0:
            raise Fail(f"zstd's output for {digest} does not test: {test.stderr.decode(errors='replace').strip()}")
        packed = hashlib.sha256()
        with open(tmp, "rb") as f:
            for chunk in iter(lambda: f.read(CHUNK), b""):
                packed.update(chunk)
        new = "sha256:" + packed.hexdigest()
        size = os.path.getsize(tmp)
        os.replace(tmp, layout.path(new))
        return new, size, "sha256:" + content.hexdigest()
    finally:
        if zstd.poll() is None:
            zstd.kill()
            zstd.wait()
        if os.path.exists(tmp):
            os.unlink(tmp)


def rewrite(layout, desc, done, cache):
    """desc's index or manifest with the new layers: its new descriptor."""
    if desc["digest"] in cache:
        return dict(cache[desc["digest"]], **{k: v for k, v in desc.items() if k not in ("mediaType", "digest", "size")})
    kind = desc["mediaType"]
    if kind in INDEXES:
        index = layout.json(desc["digest"])
        index["manifests"] = [rewrite(layout, child, done, cache) for child in kept_children(layout, index)]
        index["mediaType"] = OCI_INDEX
        new_kind = OCI_INDEX
    else:
        index = None
        manifest = layout.json(desc["digest"])
        config = layout.json(manifest["config"]["digest"])
        diff_ids = config.get("rootfs", {}).get("diff_ids", [])
        if len(diff_ids) != len(manifest["layers"]):
            raise Fail(f"{desc['digest']}: {len(manifest['layers'])} layers, but its config names {len(diff_ids)}")
        for layer, diff_id in zip(manifest["layers"], diff_ids):
            new, size, content = done[layer["digest"]]
            if content != diff_id:
                raise Fail(f"{desc['digest']}: the layer {layer['digest']} holds {content}, its config says {diff_id}")
            layer.update(mediaType=OCI_ZSTD, digest=new, size=size)
            # Annotations that describe the gzip blob do not hold for the new one.
            for key in [k for k in layer.get("annotations", {}) if "compress" in k]:
                del layer["annotations"][key]
        manifest["mediaType"] = OCI_MANIFEST
        manifest["config"]["mediaType"] = OCI_CONFIG
        index = manifest
        new_kind = OCI_MANIFEST
    digest, size = layout.put_json(index)
    cache[desc["digest"]] = {"mediaType": new_kind, "digest": digest, "size": size}
    out = dict(desc)
    out.update(mediaType=new_kind, digest=digest, size=size)
    return out


def referenced(layout, desc, found):
    found.add(desc["digest"])
    body = layout.json(desc["digest"])
    if desc["mediaType"] == OCI_INDEX:
        for child in body["manifests"]:
            referenced(layout, child, found)
    else:
        found.add(body["config"]["digest"])
        found.update(layer["digest"] for layer in body["layers"])


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("dir")
    parser.add_argument("--level", type=int, default=19, choices=range(1, 20), metavar="1-19")
    args = parser.parse_args()
    if shutil.which("zstd") is None:
        raise Fail("zstd is needed (apt-get install zstd)")
    layout = Layout(args.dir)
    with open(os.path.join(args.dir, "index.json")) as f:
        top = json.load(f)
    with open(os.path.join(args.dir, "manifest.json")) as f:
        legacy = json.load(f)

    layers, seen = {}, set()
    for desc in top["manifests"]:
        collect(layout, desc, layers, seen)
    # manifest.json (what the classic image store loads) names the same layers.
    for entry in legacy:
        for path in entry["Layers"]:
            digest = "sha256:" + os.path.basename(path)
            if digest not in layers:
                raise Fail(f"manifest.json names a layer no manifest has: {path}")

    before = sum(os.path.getsize(layout.path(d)) for d in layers)
    cpus = os.cpu_count() or 1
    workers = max(1, min(4, cpus // 4))
    threads = max(1, cpus // workers)
    order = sorted(layers, key=lambda d: -os.path.getsize(layout.path(d)))
    print(f"{len(layers)} layers, {before / 1e6:.0f} MB: zstd -{args.level}, {workers} at a time, {threads} threads each", flush=True)
    done = {}
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=workers)
    try:
        jobs = {pool.submit(recompress, layout, d, args.level, threads): d for d in order}
        step, shown, total = before / 10, 0, 0
        for job in concurrent.futures.as_completed(jobs):
            digest = jobs[job]
            done[digest] = job.result()
            total += os.path.getsize(layout.path(digest)) if layout.has(digest) else 0
            if total - shown >= step:
                shown = total
                print(f"  {len(done)}/{len(order)} layers", flush=True)
    finally:
        # A failure stops the rest at once (they are not waited for).
        pool.shutdown(wait=True, cancel_futures=True)
    after = sum(size for _, size, _ in done.values())

    cache = {}
    top["manifests"] = [rewrite(layout, desc, done, cache) for desc in top["manifests"]]
    for entry in legacy:
        entry["Layers"] = ["blobs/sha256/" + done["sha256:" + os.path.basename(p)][0].split(":", 1)[1] for p in entry["Layers"]]

    # Only what the new indexes and manifest.json name stays.
    keep = set()
    for desc in top["manifests"]:
        referenced(layout, desc, keep)
    for entry in legacy:
        keep.add("sha256:" + os.path.basename(entry["Config"]))
        keep.update("sha256:" + os.path.basename(p) for p in entry["Layers"])
    missing = [d for d in keep if not layout.has(d)]
    if missing:
        raise Fail(f"blobs named but not there: {missing[:3]}")
    removed = 0
    blobs = os.path.join(args.dir, "blobs", "sha256")
    for name in os.listdir(blobs):
        if "sha256:" + name not in keep:
            os.unlink(os.path.join(blobs, name))
            removed += 1

    for name, value in (("index.json", top), ("manifest.json", legacy)):
        tmp = os.path.join(args.dir, name + ".new")
        with open(tmp, "w") as f:
            json.dump(value, f, separators=(",", ":"))
        os.replace(tmp, os.path.join(args.dir, name))
    print(f"layers {before / 1e6:.0f} MB → {after / 1e6:.0f} MB ({100 * after / before:.0f}%); "
          f"{len(top['manifests'])} images; {removed} blobs dropped (gzip layers, attestations, old manifests)")


if __name__ == "__main__":
    try:
        main()
    except Fail as e:
        print(f"error: {e}", file=sys.stderr)
        sys.exit(1)
