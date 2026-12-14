"""Preview connected reference chains from metadata and deferred byte ranges."""
import json
import struct
from pathlib import Path

from .core import _add_pack_metadata, _merge_bundle_metadata, validate_aliases
from .viewer import MAX_READ, TensorRange, get_snapshot


def read_reference(source):
    size = source.stat().st_size if isinstance(source, Path) else source.size

    def read(start, end):
        if isinstance(source, Path):
            with source.open("rb") as handle:
                handle.seek(start)
                return handle.read(end-start)
        return source.read(start, end)

    if size < 8:
        raise ValueError("File is too short for a safetensors header.")
    length = struct.unpack("<Q", read(0, 8))[0]
    if not 2 <= length <= min(MAX_READ, size-8):
        raise ValueError("Invalid safetensors header length.")
    header = json.loads(read(8, 8+length))
    metadata = header.get("__metadata__", {})
    keys = [key for key in ("bexplains_refpack", "bexplains_references") if key in metadata]
    if len(keys) != 1:
        raise ValueError("Expected one RefPack asset or reference-set manifest.")
    manifest = json.loads(metadata[keys[0]])
    expected = "bexplains.references" if keys[0] == "bexplains_references" else "bexplains.refpack"
    if manifest.get("format") != expected or manifest.get("version") != 1:
        raise ValueError("Unsupported RefPack format or version.")
    value = manifest["references"] if expected == "bexplains.references" else manifest
    groups = value["groups"] if expected == "bexplains.references" else [value]
    for group in groups:
        for entry in group["entries"]:
            for field in ("latent", "vision", "audio_latent"):
                key = entry.pop(field + "_key", None)
                if key is None:
                    continue
                record = header[key]
                start, end = record["data_offsets"]
                if type(start) is not int or type(end) is not int or not 0 <= start <= end <= size-8-length:
                    raise ValueError("Tensor offsets exceed the source pack.")
                entry[field] = TensorRange(source, start+8+length, end+8+length, record["dtype"], record["shape"])
    if isinstance(source, Path) and expected == "bexplains.refpack":
        value["source_file"] = source.name
    return value


def maximum_megapixels(source):
    """Largest visual entry resolution; smaller entries stay unchanged below it."""
    value = read_reference(source)
    entries = value["entries"] if "entries" in value else [
        entry for group in value.get("groups", []) for entry in group["entries"]]
    resolutions = []
    for entry in entries:
        if entry.get("kind") not in ("image", "video"):
            continue
        vision = entry.get("vision")
        if vision is None or len(vision.shape) < 3:
            continue
        height, width = int(vision.shape[1]), int(vision.shape[2])
        if height > 0 and width > 0:
            resolutions.append(height * width / 1_000_000)
    if not resolutions:
        raise ValueError("This pack has no visual entries to limit.")
    return max(resolutions)


def chain_reference(recipe, file_path, depth=0, budget=None):
    if budget is None:
        budget = [256]
    budget[0] -= 1
    if depth > 64 or budget[0] < 0 or not isinstance(recipe, dict):
        raise ValueError("This chain exceeds the inspection limit of 64 levels or 256 inputs.")

    def child(value):
        return chain_reference(value, file_path, depth+1, budget)

    op = recipe.get("op")
    if op == "empty":
        return None
    if op == "file":
        value = read_reference(file_path(recipe.get("kind"), recipe.get("filename", "")))
        if recipe.get("kind") == "asset" and value.get("format") == "bexplains.refpack":
            value["source_file"] = recipe["filename"]
        return value
    if op == "snapshot":
        return read_reference(get_snapshot(recipe.get("token")))
    if op == "add":
        pack = child(recipe["pack"])
        references = child(recipe["references"]) if recipe.get("references") else None
        if pack is not None and "groups" in pack:
            raise ValueError("Add RefPack requires an asset, not a reference set.")
        return _add_pack_metadata(pack, references, recipe.get("role", "subject"), 0, recipe.get("alias", ""))
    if op == "merge":
        bundles = [child(item) for item in recipe["bundles"]]
        if len(bundles) < 2 or any(not isinstance(bundle, dict) or not bundle.get("groups") for bundle in bundles):
            raise ValueError("Connect at least two nonempty reference sets to inspect a merge.")
        result = _merge_bundle_metadata(bundles)
        validate_aliases(result)
        return result
    raise ValueError("Unsupported chain input. Execute its producing node first.")
