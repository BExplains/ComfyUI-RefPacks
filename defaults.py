"""Edit saved asset defaults without decoding or materializing tensors."""
import json
import os
import shutil
import struct
import tempfile
from threading import RLock

from .core import ROLES, validate_aliases
from .viewer import MAX_READ
from .viewer_chain import read_reference

KEYS = {"role": "refpacks.default_role", "alias": "refpacks.default_alias"}
edit_lock = RLock()


def revision(path):
    stat = path.stat()
    return f"{stat.st_ino}:{stat.st_size}:{stat.st_mtime_ns}"


def choices(pack):
    if pack.get("format") != "bexplains.refpack":
        raise ValueError("Choose an individual RefPack.")
    kinds = {e["kind"] for e in pack["entries"]}
    allowed = {"video": {"video", "motion"}, "audio": {"audio"}}
    specific = set().union(*allowed.values())
    roles = [role for role in ROLES if role == "reference" or
             (kinds == {"image"} and role not in specific) or
             any(kinds == {kind} and role in values for kind, values in allowed.items())]
    return roles


def preserve_defaults(path, manifest):
    try:
        saved = defaults(path)["values"]
    except (ValueError, KeyError, TypeError):
        # An explicit overwrite can replace a damaged file or a different format.
        return
    custom = manifest.get("custom_metadata", {})
    for field, value in saved.items():
        key = KEYS[field]
        if key in custom or "default_" + field in manifest:
            continue
        if field == "role" and value not in choices(manifest):
            continue
        custom = {**custom, key: value}
        manifest["custom_metadata"] = custom


def defaults(path, change=None):
    with edit_lock:
        version = revision(path)
        roles = choices(read_reference(path))
        with path.open("rb") as source:
            size, = struct.unpack("<Q", source.read(8))
            if not 2 <= size <= MAX_READ:
                raise ValueError("Invalid header size.")
            header = json.loads(source.read(size))
            meta = header["__metadata__"]
            pack = json.loads(meta["bexplains_refpack"])
            custom = pack.get("custom_metadata", {})
            if not isinstance(custom, dict):
                raise ValueError("Invalid custom metadata.")
            values = {}
            for field, key in KEYS.items():
                value = custom.get(key, meta.get(key, pack.get("default_" + field, "")))
                if isinstance(value, str) and value.strip():
                    if field == "role" and value not in roles:
                        continue
                    if field == "alias":
                        try:
                            validate_aliases({"groups": [{"alias": value}]})
                        except ValueError:
                            continue
                    values[field] = value
            if change is None:
                return dict(values=values, revision=version, roles=roles)
            if not isinstance(change, dict) or change.get("revision") != version:
                raise ValueError("The file changed. Reopen the pack before editing.")
            field, value = change.get("field"), change.get("value")
            if field not in ("alias", "role") or not isinstance(value, str):
                raise ValueError("Invalid default.")
            value = value.strip()
            if field == "role" and value and value not in roles:
                raise ValueError("Choose a compatible role.")
            if field == "alias":
                validate_aliases({"groups": [{"alias": value}]})
            key = KEYS[field]
            meta.pop(key, None)
            pack.pop("default_" + field, None)
            if value:
                custom[key] = value
            else:
                custom.pop(key, None)
            if custom:
                pack["custom_metadata"] = custom
            else:
                pack.pop("custom_metadata", None)
            meta["bexplains_refpack"] = json.dumps(pack, ensure_ascii=False)
            encoded = json.dumps(header, ensure_ascii=False).encode()
            encoded += b" " * (-len(encoded) % 8)
            if len(encoded) > MAX_READ:
                raise ValueError("Metadata too large.")
            fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
            try:
                with os.fdopen(fd, "wb") as out:
                    out.write(struct.pack("<Q", len(encoded)))
                    out.write(encoded)
                    shutil.copyfileobj(source, out, 1024 * 1024)
                source.close()
                if revision(path) != version:
                    raise ValueError("The file changed. Reopen the pack before editing.")
                os.replace(tmp, path)
            finally:
                if os.path.exists(tmp):
                    os.unlink(tmp)
            return {"field": field, "value": value}
