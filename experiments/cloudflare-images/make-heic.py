"""Generate the optional test HEIC in memory from the synthetic JPEG on stdin."""
import io
import sys

import pillow_heif
from PIL import Image

pillow_heif.register_heif_opener()
with Image.open(io.BytesIO(sys.stdin.buffer.read())) as source:
    if source.format != "JPEG" or source.size != (900, 600):
        raise ValueError("unexpected sample")
    exif = source.info["exif"]
    output = io.BytesIO()
    source.save(output, format="HEIF", quality=85, exif=exif)

data = output.getvalue()
with Image.open(io.BytesIO(data)) as check:
    check.load()
    if (check.format != "HEIF" or check.size != (900, 600)
            or check.info.get("exif") != exif or not data.endswith(exif)):
        raise ValueError("unexpected HEIC layout")
sys.stdout.buffer.write(data)
