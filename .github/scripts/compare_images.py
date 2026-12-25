"""Show the differences between two OCI image archives.

The script shows the config first, then the files of each layer that is
different. The ``reproducible`` job in CI uses it.
"""

import gzip
import hashlib
import io
import json
import sys
import tarfile


def blob(archive: tarfile.TarFile, digest: str) -> bytes:
    """Read one blob from the archive.

    :param archive: The image archive.
    :param digest: The digest of the blob, as ``sha256:<hex>``.
    :returns: The bytes of the blob.
    """
    return archive.extractfile(f"blobs/sha256/{digest.split(':')[1]}").read()  # type: ignore[union-attr]


def image(path: str) -> tuple[dict, list[bytes]]:
    """Read the config and the layers of the first image in an archive.

    :param path: The path of the image archive.
    :returns: The config, and the bytes of each layer in sequence.
    """
    with tarfile.open(path) as archive:
        first = json.loads(blob_index(archive))["manifests"][0]
        manifest = json.loads(blob(archive, first["digest"]))
        return json.loads(blob(archive, manifest["config"]["digest"])), [
            blob(archive, layer["digest"]) for layer in manifest["layers"]
        ]


def blob_index(archive: tarfile.TarFile) -> bytes:
    """Read the index of the archive, ``index.json``.

    :param archive: The image archive.
    :returns: The bytes of the index.
    """
    return archive.extractfile("index.json").read()  # type: ignore[union-attr]


def files(layer: bytes) -> dict[str, tuple]:
    """Make a list of the files in a layer, with the data that can change.

    The script cannot read a zstd layer. For such a layer, the result has
    one line that tells this.

    :param layer: The bytes of the layer, as tar, gzip or zstd.
    :returns: For each file name, its mode, uid, gid, mtime, link and a
        short SHA-256 of its content.
    """
    if layer[:4] == b"\x28\xb5\x2f\xfd":
        return {"(a zstd layer: this script cannot show its files)": ()}
    data = gzip.decompress(layer) if layer[:2] == b"\x1f\x8b" else layer
    out = {}
    with tarfile.open(fileobj=io.BytesIO(data)) as t:
        for m in t:
            content = t.extractfile(m).read() if m.isfile() else b""  # type: ignore[union-attr]
            digest = hashlib.sha256(content).hexdigest()[:12]
            out[m.name] = (m.mode, m.uid, m.gid, int(m.mtime), m.linkname, digest)
    return out


def main(a: str, b: str) -> None:
    """Show the differences between the two archives.

    :param a: The path of the first image archive.
    :param b: The path of the second image archive.
    """
    (config_a, layers_a), (config_b, layers_b) = image(a), image(b)
    for key in sorted(set(config_a) | set(config_b)):
        if config_a.get(key) != config_b.get(key):
            was = json.dumps(config_a.get(key))[:200]
            now = json.dumps(config_b.get(key))[:200]
            print(f"config {key}: {was} != {now}")
    if len(layers_a) != len(layers_b):
        print(f"{len(layers_a)} layers != {len(layers_b)}")
    for i, (la, lb) in enumerate(zip(layers_a, layers_b, strict=False)):
        if la == lb:
            continue
        fa, fb = files(la), files(lb)
        differ = [n for n in sorted(set(fa) | set(fb)) if fa.get(n) != fb.get(n)]
        fields = "mode, uid, gid, mtime, link, sha256"
        print(f"layer {i}: {len(differ)} files are different ({fields})")
        for name in differ[:40]:
            print(f"  {name}: {fa.get(name)} != {fb.get(name)}")


if __name__ == "__main__":
    main(*sys.argv[1:3])
