"""Shared preparation and conditioning nodes."""
import math
import torch
from .core import FORMAT, VERSION, validate_pack
from .adapters import flux2, ltxv
from .media import extract_media
from .provenance import encoder_class, guess_family

CATEGORY = "BExplains/RefPacks"
PACK_TYPE = "BEXPLAINS_REFPACK"
SET_TYPE = "BEXPLAINS_REFERENCES"



def _canvas(width, height, multiple):
    if width < multiple or height < multiple or width % multiple or height % multiple:
        raise ValueError(f"Width and height must be positive multiples of {multiple} for this conditioning operation.")


def _pixels(image, width, height):
    import comfy.utils
    return comfy.utils.common_upscale(image[..., :3].movedim(-1, 1), width, height, "lanczos", "center").movedim(1, -1)


def _entry(vae, pixels, kind, **metadata):
    z = vae.encode(pixels)
    if not isinstance(z, torch.Tensor) or z.is_nested:
        raise ValueError("VAE encoding must return a plain tensor for RefPack storage.")
    return {"kind": kind, "latent": z.detach().cpu().contiguous(),
            "vision": pixels.detach().cpu().float().contiguous(), **metadata}


def _pack(vae, name, entries):
    encoder = encoder_class(vae)
    return validate_pack({"format": FORMAT, "version": VERSION, "name": name,
        "target": "generic", "source_target": guess_family(encoder) or "generic",
        "encoder_class": encoder, "entries": entries})


def _entries(references):
    if not references or not references.get("groups"):
        raise ValueError("Add at least one reference pack.")
    entries = []
    report = []
    for group in references["groups"]:
        for e in group["entries"]:
            if e["kind"] == "audio":
                raise ValueError("This conditioning operation requires visual references.")
            entries.append(e)
            report.append(f"Reference {len(entries)}: {group['role']} | {group['name']} | {group.get('source_file') or '(unsaved)'}")
    return entries, "\n".join(report)


class BExplainsEncodeImageReferences:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"vae": ("VAE",), "images": ("IMAGE",),
            "name": ("STRING", {"default": "reference"}),
            "width": ("INT", {"default": 1024, "min": 64, "max": 8192, "step": 1}),
            "height": ("INT", {"default": 1024, "min": 64, "max": 8192, "step": 1})}}
    RETURN_TYPES = (PACK_TYPE,)
    RETURN_NAMES = ("refpack",)
    FUNCTION = "encode"
    CATEGORY = CATEGORY
    DESCRIPTION = "Encode each image with the connected VAE and save its latent and prepared pixels."

    def encode(self, vae, images, model_family=None, name="reference", width=1024, height=1024):
        # Keep the former positional argument for Python callers.
        _canvas(width, height, 1)
        entries = [_entry(vae, _pixels(image.unsqueeze(0), width, height), "image") for image in images]
        return (_pack(vae, name, entries),)


class BExplainsEncodeVideoReference:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"vae": ("VAE",), "frames": ("IMAGE",),
            "name": ("STRING", {"default": "video_reference"}),
            "fps": ("FLOAT", {"default": 25.0, "min": 1.0, "max": 120.0}),
            "width": ("INT", {"default": 768, "min": 64, "max": 8192, "step": 1}),
            "height": ("INT", {"default": 512, "min": 64, "max": 8192, "step": 1})}}
    RETURN_TYPES = (PACK_TYPE,)
    RETURN_NAMES = ("refpack",)
    FUNCTION = "encode"
    CATEGORY = CATEGORY
    DESCRIPTION = "Encode a clip with the connected VAE and save its latent, prepared frames, and timestamps."

    def encode(self, vae, frames, name, fps, width, height, model_family=None):
        _canvas(width, height, 1)
        if not math.isfinite(fps) or fps <= 0 or frames.shape[0] < 1:
            raise ValueError("Supply frames and a positive finite source frame rate.")
        pixels = _pixels(frames, width, height)
        # Preserve explicit requests from callers of the previous Python API.
        count = ltxv.reference_frame_count(len(pixels)) if model_family == "LTXV 0.9.8" else len(pixels)
        if count > len(pixels):
            pixels = torch.cat([pixels, pixels[-1:].repeat(count - len(pixels), 1, 1, 1)])
        entry = _entry(vae, pixels, "video", timestamps=[i / fps for i in range(count)],
                       fps=fps, frame_count=count, source_frame_count=len(frames))
        return (_pack(vae, name, [entry]),)


class _Receiver:
    RETURN_TYPES = ("MODEL", "CONDITIONING", "CONDITIONING", "LATENT", "VAE", "STRING")
    RETURN_NAMES = ("model", "positive", "negative", "latent", "vae", "reference_report")
    FUNCTION = "encode"
    CATEGORY = CATEGORY

    @classmethod
    def _inputs(cls):
        return {"model": ("MODEL",), "clip": ("CLIP",), "vae": ("VAE",), "references": (SET_TYPE,),
            "prompt": ("STRING", {"multiline": True, "default": ""}),
            "negative_prompt": ("STRING", {"multiline": True, "default": ""}),
            "width": ("INT", {"default": 1024, "min": 64, "max": 8192, "step": 16}),
            "height": ("INT", {"default": 1024, "min": 64, "max": 8192, "step": 16})}

    def _prepare(self, adapter, clip, references, prompt, negative_prompt, width, height):
        _canvas(width, height, adapter.MULTIPLE)
        entries, report = _entries(references)
        # Validate before running expensive text encoders.
        for e in entries:
            adapter.validate(e["latent"], e["kind"])
        if hasattr(adapter, "check_entries"):
            adapter.check_entries(entries, width, height)
        positive = clip.encode_from_tokens_scheduled(clip.tokenize(prompt))
        negative = clip.encode_from_tokens_scheduled(clip.tokenize(negative_prompt))
        return entries, report, positive, negative


class BExplainsRefPackToImage(_Receiver):
    @classmethod
    def INPUT_TYPES(cls):
        inputs = cls._inputs()
        inputs.update(batch_size=("INT", {"default": 1, "min": 1, "max": 64}),
                      guidance=("FLOAT", {"default": 4.0, "min": 0.0, "max": 100.0}))
        return {"required": inputs}
    DESCRIPTION = "Attach cached image reference latents and prepare an empty 128-channel image latent on a 16-pixel grid. Use with a workflow that accepts this conditioning and latent layout."

    def encode(self, model, clip, vae, references, prompt, negative_prompt, width, height, batch_size, guidance):
        import comfy.model_management
        entries, report, positive, negative = self._prepare(flux2, clip, references, prompt, negative_prompt, width, height)
        positive, negative, latent, details = flux2.receive(positive, negative, entries, width, height, batch_size, guidance, comfy.model_management.intermediate_device())
        return model, positive, negative, latent, vae, report + "\n" + details


class BExplainsRefPackToVideo(_Receiver):
    @classmethod
    def INPUT_TYPES(cls):
        inputs = cls._inputs()
        inputs["width"] = ("INT", {"default": 768, "min": 64, "max": 8192, "step": 32})
        inputs["height"] = ("INT", {"default": 512, "min": 64, "max": 8192, "step": 32})
        inputs.update(length=("INT", {"default": 97, "min": 9, "max": 4096,
                      "tooltip": "Output video frames. The LTXV adapter rounds up to 8n+1."}),
                      frame_rate=("FLOAT", {"default": 25.0, "min": 1.0, "max": 120.0}),
                      strength=("FLOAT", {"default": 1.0, "min": 0.0, "max": 1.0}))
        return {"required": inputs}
    DESCRIPTION = "Prepare a first-image or leading-video guide, noise mask and frame-rate conditioning using the LTXV 0.9.8 latent layout. Use with a workflow that accepts this prefix format."

    def encode(self, model, clip, vae, references, prompt, negative_prompt, width, height, length, frame_rate, strength):
        import comfy.model_management
        entries, report, positive, negative = self._prepare(ltxv, clip, references, prompt, negative_prompt, width, height)
        positive, negative, latent, details = ltxv.receive(positive, negative, entries, width, height, length, frame_rate, strength, comfy.model_management.intermediate_device())
        return model, positive, negative, latent, vae, report + "\n" + details


class BExplainsInspectReferences:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"references": (SET_TYPE,)},
                "optional": {"vae": ("VAE", {"tooltip": "Matching image/video VAE for reconstructing full visual latents. Leave disconnected to return cached pixels."}),
                             "audio_vae": ("VAE", {"tooltip": "Matching audio VAE for reconstructing stored audio latents."})}}
    RETURN_TYPES = (SET_TYPE, "STRING", "IMAGE", "AUDIO")
    RETURN_NAMES = ("references", "report", "Images", "Audio")
    OUTPUT_IS_LIST = (False, False, True, True)
    FUNCTION = "inspect"
    CATEGORY = CATEGORY
    OUTPUT_NODE = True

    def inspect(self, references, audio_vae=None, vae=None):
        lines = []
        for group in references.get("groups", []):
            lines.append(f"{group['role']}: {group['name']} | target: {group.get('target', group.get('source_target'))} | encoder: {group.get('encoder_class', 'unspecified')} | file: {group.get('source_file') or '(unsaved)'}")
            for e in group["entries"]:
                z = e.get("latent", e.get("audio_latent"))
                lines.append(f"  {e['kind']}: {list(z.shape)}")
        images, audio, media_report = extract_media(references, audio_vae, vae)
        report = "\n".join(lines + ["", media_report])
        return {"ui": {"text": [report]}, "result": (references, report, images, audio)}
