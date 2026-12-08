"""Encode an on-demand browser preview from already decoded CPU frames."""
from fractions import Fraction
import io

import torch


def encode_video(pixels, fps):
    # PyAV is supplied by ComfyUI; no model, VAE or external encoder is invoked.
    import av

    _, height, width, _ = pixels.shape
    scale = min(1.0, 1280 / max(width, height))
    out_width = max(2, int(width * scale) // 2 * 2)
    out_height = max(2, int(height * scale) // 2 * 2)
    buffer = io.BytesIO()
    with av.open(buffer, mode="w", format="mp4") as container:
        stream = container.add_stream("libx264", rate=Fraction(str(fps)).limit_denominator(100000))
        stream.width, stream.height = out_width, out_height
        stream.pix_fmt = "yuv420p"
        stream.options = {"preset": "veryfast", "crf": "23"}
        for pixels_frame in pixels:
            rgb = pixels_frame.detach().mul(255).clamp(0, 255).to(device="cpu", dtype=torch.uint8).numpy()
            frame = av.VideoFrame.from_ndarray(rgb, format="rgb24").reformat(width=out_width, height=out_height, format="yuv420p")
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    return buffer.getvalue()
