"""Render face-ID labels on one native CAD capture; does not edit Studio."""
import json
import sys
from PIL import Image, ImageDraw, ImageFont


def main():
    with open(sys.argv[1], encoding="utf-8") as stream:
        data = json.load(stream)
    image = Image.open(data["input"]).convert("RGB")
    if image.size != (data["width"], data["height"]):
        raise ValueError("Capture dimensions changed")
    image = image.resize(tuple(data.get("output_size", image.size)), Image.Resampling.LANCZOS)
    draw = ImageDraw.Draw(image)
    try:
        font = ImageFont.truetype("DejaVuSans.ttf", 14)
    except OSError:
        font = ImageFont.load_default(size=14)
    for label in data["labels"]:
        x, y, w, h = (label[k] for k in ("x", "y", "width", "height"))
        center = (x + w / 2, y + h / 2)
        draw.line((tuple(label["anchor"]), center), fill="black", width=3)
        draw.line((tuple(label["anchor"]), center), fill=label["color_hex"], width=1)
        draw.rectangle((x, y, x + w, y + h), fill=label["color_hex"], outline="black", width=1)
        draw.text((x + 4, y + 2), label["text"], font=font, fill=label["text_color"])
    with open(data["output"], "xb") as stream:
        image.save(stream, format="PNG")


if __name__ == "__main__":
    main()
