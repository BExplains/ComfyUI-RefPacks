"""Best-effort VAE provenance for prepared RefPacks."""
import re

VAE_NAME_KEY = "refpacks.vae_name"


def encoder_class(vae):
    encoder = getattr(vae, "first_stage_model", None)
    cls = type(vae if encoder is None else encoder)
    return f"{cls.__module__}.{cls.__qualname__}"


def guess_family(source):
    name = re.sub(r"[^a-z0-9]", "", source.lower())
    if "flux2" in name:
        return "flux2"
    if "minimaxh3" in name or "ph3imagevae" in name:
        return "h3"
    if any(marker in name for marker in ("ltxv", "ltx2", "lightricks")):
        return "ltx"
    return None


def record_vae_source(pack, prompt, node_id, input_name):
    """Read the selected filename when the queued graph identifies a VAE loader."""
    link = (prompt or {}).get(str(node_id), {}).get("inputs", {}).get(input_name)
    if not isinstance(link, list) or len(link) != 2 or link[1] != 0:
        return pack
    loader = prompt.get(str(link[0]), {})
    if loader.get("class_type") != "VAELoader":
        return pack
    name = loader.get("inputs", {}).get("vae_name")
    if not isinstance(name, str) or not name:
        return pack
    result = {**pack, "custom_metadata": {**pack.get("custom_metadata", {}), VAE_NAME_KEY: name}}
    if pack.get("source_target") == "generic":
        result["source_target"] = guess_family(name.replace("\\", "/").rsplit("/", 1)[-1]) or "generic"
    return result
