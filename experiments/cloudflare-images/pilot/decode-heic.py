"""Decode a local still HEIC for preview only. The original is kept separately."""
import io
import sys

from PIL import Image, ImageOps
import pillow_heif

pillow_heif.register_heif_opener()
with Image.open(io.BytesIO(sys.stdin.buffer.read()), formats=["HEIF"]) as source:
    if source.n_frames != 1 or source.width * source.height > 70_000_000:
        raise ValueError("unsupported image")
    image = ImageOps.exif_transpose(source)
    image.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
    preview = image.convert("RGB")
    preview.info.clear()
    preview.save(sys.stdout.buffer, format="PNG")
