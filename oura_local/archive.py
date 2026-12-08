"""Safe zip extraction, shared by the downloader and importer."""
import zipfile
from pathlib import Path


def extract_zip(zip_path: Path, dest: Path) -> list[Path]:
    out = []
    root = dest.resolve()
    with zipfile.ZipFile(zip_path) as z:
        for name in z.namelist():
            target = (dest / name).resolve()
            if root not in target.parents and target != root:
                raise ValueError(f"unsafe path in zip: {name}")
            if name.endswith("/"):
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(z.read(name))
            out.append(target)
    return out
