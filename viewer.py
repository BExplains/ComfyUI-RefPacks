"""Read-only inspection of node results without retaining tensor allocations."""
from collections import OrderedDict
from functools import wraps
import inspect
import json
import struct
from threading import RLock
import uuid
import weakref

import torch

from .provenance import record_vae_source

TYPES = {torch.float16: "F16", torch.bfloat16: "BF16", torch.float32: "F32", torch.float64: "F64",
         torch.int8: "I8", torch.uint8: "U8", torch.int16: "I16", torch.int32: "I32", torch.int64: "I64", torch.bool: "BOOL"}
MAX_READ = 100_000_000
SNAPSHOTS = OrderedDict()
LOCK = RLock()


class TensorRange:
    """Tensor bytes in a saved file or another inspection, read only on demand."""
    def __init__(self, source, start, end, dtype, shape):
        self.source, self.start, self.end = source, start, end
        self.dtype, self.shape = dtype, shape
        self.stamp = None
        if hasattr(source, "stat"):
            stat = source.stat()
            self.stamp = (stat.st_mtime_ns, stat.st_size)

    def read(self, start, end):
        if self.stamp is None:
            return self.source.read(self.start + start, self.start + end)
        stat = self.source.stat()
        if self.stamp != (stat.st_mtime_ns, stat.st_size):
            raise ValueError("A source pack changed. Close and reopen the chain inspector.")
        with self.source.open("rb") as handle:
            handle.seek(self.start + start)
            return handle.read(end - start)


class Snapshot:
    def __init__(self, value, name="Node references", decoded_images=None):
        self.tensors = []
        self.videos = {}
        if decoded_images is not None:
            groups = value.get("groups", [value])
            images = iter(decoded_images)
            position = 0
            for group in groups:
                for entry in group["entries"]:
                    position += 1
                    if entry.get("kind") not in ("image", "video"):
                        continue
                    pixels = next(images, None)
                    if entry["kind"] == "video" and isinstance(pixels, torch.Tensor) and pixels.ndim == 4 and pixels.shape[0] > 0 and pixels.shape[-1] == 3:
                        self.videos[position] = (weakref.ref(pixels), entry.get("fps", 24.0))
        descriptors = {}
        offset = 0

        def entries(records, prefix):
            nonlocal offset
            result = []
            for i, entry in enumerate(records):
                record = {k: v for k, v in entry.items() if not isinstance(v, (torch.Tensor, TensorRange))}
                for field in ("latent", "vision", "audio_latent"):
                    tensor = entry.get(field)
                    if tensor is None:
                        continue
                    key = f"{prefix}.{i}.{field}"
                    stored = isinstance(tensor, TensorRange)
                    length = tensor.end - tensor.start if stored else tensor.numel() * tensor.element_size()
                    descriptors[key] = {"dtype": tensor.dtype if stored else TYPES[tensor.dtype], "shape": list(tensor.shape), "data_offsets": [offset, offset + length]}
                    self.tensors.append((offset, offset + length, tensor if stored else weakref.ref(tensor)))
                    offset += length
                    record[field + "_key"] = key
                result.append(record)
            return result

        if "groups" in value:
            groups = []
            for i, group in enumerate(value["groups"]):
                groups.append({**{k: v for k, v in group.items() if k != "entries"},
                               "entries": entries(group["entries"], f"groups.{i}.entries")})
            manifest = {"format": "bexplains.references", "version": 1, "name": name,
                        "references": {**{k: v for k, v in value.items() if k != "groups"}, "groups": groups}}
            meta_key = "bexplains_references"
        else:
            manifest = {**{k: v for k, v in value.items() if k != "entries"}, "entries": entries(value["entries"], "references")}
            meta_key = "bexplains_refpack"
        encoded = json.dumps({"__metadata__": {meta_key: json.dumps(manifest)}, **descriptors}, ensure_ascii=False).encode("utf-8")
        encoded += b" " * (-len(encoded) % 8)
        self.header = struct.pack("<Q", len(encoded)) + encoded
        self.size = len(self.header) + offset
        self.name = str(manifest.get("name") or "Node references") + ".safetensors"

    def video_frames(self, position):
        if position not in self.videos:
            raise LookupError("Run the Inspect node with its matching visual VAE to preview decoded video.")
        reference, fps = self.videos[position]
        pixels = reference()
        if pixels is None:
            raise LookupError("Decoded frames have been released. Run the Inspect node with its VAE again.")
        if not isinstance(fps, (int, float)) or not 0 < fps <= 1000:
            raise ValueError("The stored video frame rate is invalid.")
        return pixels, fps

    def video_info(self):
        info = {}
        for position, (reference, fps) in self.videos.items():
            pixels = reference()
            if pixels is not None:
                n, h, w, _ = pixels.shape
                info[position] = {"frames": n, "width": w, "height": h, "fps": fps}
        return info

    def read(self, start, end):
        if not 0 <= start <= end <= self.size or end - start > MAX_READ:
            raise ValueError("Invalid inspection byte range.")
        chunks = [self.header[start:min(end, len(self.header))]] if start < len(self.header) else []
        for low, high, reference in self.tensors:
            a, b = max(start - len(self.header), low), min(end - len(self.header), high)
            if a >= b:
                continue
            if isinstance(reference, TensorRange):
                chunks.append(reference.read(a-low, b-low))
                continue
            tensor = reference()
            if tensor is None:
                raise LookupError("This node result has been released. Execute the node again or open a saved pack.")
            # Only the requested bytes are copied; latent tensors are never read by the viewer.
            data = tensor.detach().contiguous().view(torch.uint8).reshape(-1)
            chunks.append(data[a-low:b-low].cpu().numpy().tobytes())
        return b"".join(chunks)


def remember(value, name="Node references", decoded_images=None):
    snapshot = Snapshot(value, name, decoded_images)
    token = uuid.uuid4().hex
    with LOCK:
        SNAPSHOTS[token] = snapshot
        while len(SNAPSHOTS) > 128:
            SNAPSHOTS.popitem(last=False)
    return token


def get_snapshot(token):
    with LOCK:
        if token not in SNAPSHOTS:
            raise LookupError("This inspection has expired. Execute the node again or open a saved pack.")
        return SNAPSHOTS[token]


def is_reference(value):
    return isinstance(value, dict) and (isinstance(value.get("groups"), list) or
                                       value.get("format") == "bexplains.refpack")


def install_node_viewers(classes):
    """Add hidden execution context and UI data; preserve direct Python callers."""
    for cls in dict.fromkeys(classes.values()):
        if cls.__dict__.get("_refpacks_viewer_installed"):
            continue
        schema = cls.INPUT_TYPES()
        slots = [slot for section in ("required", "optional") for slot in schema.get(section, {}).values()]
        if not any(slot[0] in ("BEXPLAINS_REFPACK", "BEXPLAINS_REFERENCES") for slot in slots) and not any(
                slot in ("BEXPLAINS_REFPACK", "BEXPLAINS_REFERENCES") for slot in cls.RETURN_TYPES):
            continue
        original_schema = cls.INPUT_TYPES
        original = getattr(cls, cls.FUNCTION)
        signature = inspect.signature(original)

        vae_input = next((name for name in ("vae", "audio_vae") if name in schema.get("required", {})), None)
        capture_vae = vae_input if cls.FUNCTION == "encode" and "BEXPLAINS_REFPACK" in cls.RETURN_TYPES else None

        def input_types(original_schema=original_schema, capture_vae=capture_vae):
            schema = original_schema()
            hidden = {**schema.get("hidden", {}), "refpacks_viewer_id": "UNIQUE_ID"}
            if capture_vae:
                hidden["refpacks_prompt"] = "PROMPT"
            return {**schema, "hidden": hidden}

        image_output = cls.RETURN_TYPES.index("IMAGE") if cls.FUNCTION == "inspect" and "IMAGE" in cls.RETURN_TYPES else None

        def wrap(original, signature, image_output, capture_vae):
            @wraps(original)
            def execute(self, *args, **kwargs):
                node_id = kwargs.pop("refpacks_viewer_id", None)
                prompt = kwargs.pop("refpacks_prompt", None)
                result = original(self, *args, **kwargs)
                if node_id is None:
                    return result
                outputs = result.get("result", ()) if isinstance(result, dict) else result
                if capture_vae and prompt:
                    outputs = tuple(
                        record_vae_source(value, prompt, node_id, capture_vae)
                        if isinstance(value, dict) and value.get("format") == "bexplains.refpack" else value
                        for value in outputs
                    )
                bound = signature.bind_partial(self, *args, **kwargs)
                decoded = outputs[image_output] if image_output is not None and bound.arguments.get("vae") is not None else None
                values = [("Output", v) for v in outputs if is_reference(v)]
                if not values:
                    values = [("Input", v) for v in bound.arguments.values() if is_reference(v)]
                # Disabled loaders and nodes without reference values still open the drop area.
                items = [{"token": remember(value, decoded_images=decoded), "label": f"{direction}: {value.get('name', 'reference set')}",
                          "direction": direction, "kind": "bundle" if "groups" in value else "asset"}
                         for direction, value in values]
                ui = dict(result.get("ui", {})) if isinstance(result, dict) else {}
                ui["refpacks_viewer"] = items
                return {**(result if isinstance(result, dict) else {}), "ui": ui, "result": outputs}
            return execute

        cls.INPUT_TYPES = staticmethod(input_types)
        setattr(cls, cls.FUNCTION, wrap(original, signature, image_output, capture_vae))
        if hasattr(cls, "IS_CHANGED"):
            original_changed = cls.IS_CHANGED

            def changed(*args, refpacks_viewer_id=None, original_changed=original_changed, **kwargs):
                return original_changed(*args, **kwargs)

            cls.IS_CHANGED = staticmethod(changed)
        cls._refpacks_viewer_installed = True
