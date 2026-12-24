"""Where two OCI image archives differ: the config, then each differing layer's
files (CI's reproducible job)."""

import gzip
import hashlib
import io
import json
import sys
import tarfile


def blob(archive: tarfile.TarFile, digest: str) -> bytes:
    return archive.extractfile(f"blobs/sha256/{digest.split(':')[1]}").read()  # type: ignore[union-attr]


def image(path: str) -> tuple[dict, list[bytes]]:
    archive = tarfile.open(path)
    manifest = json.loads(blob(archive, json.loads(blob_index(archive))["manifests"][0]["digest"]))
    return json.loads(blob(archive, manifest["config"]["digest"])), [
        blob(archive, layer["digest"]) for layer in manifest["layers"]
    ]


def blob_index(archive: tarfile.TarFile) -> bytes:
    return archive.extractfile("index.json").read()  # type: ignore[union-attr]


def files(layer: bytes) -> dict[str, tuple]:
    if layer[:4] == b"\x28\xb5\x2f\xfd":
        return {"(a zstd layer: its files aren't listed here)": ()}
    data = gzip.decompress(layer) if layer[:2] == b"\x1f\x8b" else layer
    out = {}
    with tarfile.open(fileobj=io.BytesIO(data)) as t:
        for m in t:
            content = t.extractfile(m).read() if m.isfile() else b""  # type: ignore[union-attr]
            out[m.name] = (m.mode, m.uid, m.gid, int(m.mtime), m.linkname, hashlib.sha256(content).hexdigest()[:12])
    return out


def main(a: str, b: str) -> None:
    (config_a, layers_a), (config_b, layers_b) = image(a), image(b)
    for key in sorted(set(config_a) | set(config_b)):
        if config_a.get(key) != config_b.get(key):
            print(f"config {key}: {json.dumps(config_a.get(key))[:200]} != {json.dumps(config_b.get(key))[:200]}")
    if len(layers_a) != len(layers_b):
        print(f"{len(layers_a)} layers != {len(layers_b)}")
    for i, (la, lb) in enumerate(zip(layers_a, layers_b, strict=False)):
        if la == lb:
            continue
        fa, fb = files(la), files(lb)
        differ = [n for n in sorted(set(fa) | set(fb)) if fa.get(n) != fb.get(n)]
        print(f"layer {i}: {len(differ)} files differ (mode, uid, gid, mtime, link, sha256)")
        for name in differ[:40]:
            print(f"  {name}: {fa.get(name)} != {fb.get(name)}")


if __name__ == "__main__":
    main(*sys.argv[1:3])
