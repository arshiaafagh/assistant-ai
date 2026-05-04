---
name: linux-tools
description: "Use when the task involves media processing, document format conversion, image manipulation, shell pipelines, or any Linux binary beyond Python. Applies to code-execution when the planner should choose bash over python."
license: Proprietary. LICENSE.txt has complete terms
applies_to:
  tools: [code-execution]
  default_for_tools: []
  output_formats: [audio, video, archive]
  match_regex: "\\b(video|audio|ffmpeg|convert|trim|transcode|pandoc|markdown.{0,10}pdf|docx.{0,10}pdf|pdf.{0,10}docx|imagemagick|magick|resize.{0,10}image|batch.{0,10}image|shell|bash|jq|json.{0,10}transform|archive|zip.{0,10}folder|tar|unzip|extract|compress|epub|ebook|thumbnail|screenshot|waveform|mp3|mp4|wav|m4a|webm|ogg|gif|tiff|webp|rtf|odt|ics|calendar)\\b"
---

# Linux Tools Skill

This skill applies when the user's task is better served by running Linux system binaries than by pure Python. Use it to guide language selection and script structure.

## Language choice

Prefer `bash` when the task involves:
- Chaining standard Unix tools (find, grep, awk, sed, sort, cut, tr)
- Calling any of the binaries listed below
- Archive creation or extraction
- Multi-step pipelines where each step produces an intermediate file

Prefer `python` for data analysis, spreadsheets, Word/Excel/PDF generation using the pre-installed Python packages, or when the task is purely algorithmic.

## Output rule (all languages)

Always write deliverables to the `outputs/` subdirectory:

```bash
mkdir -p outputs
ffmpeg -i input.mp4 -q:a 0 outputs/audio.mp3
```

## ffmpeg — Media processing

### Convert video to audio
```bash
ffmpeg -i input.mp4 -vn -q:a 0 outputs/audio.mp3
```

### Trim a video clip (start 00:01:00, duration 30s)
```bash
ffmpeg -ss 00:01:00 -i input.mp4 -t 30 -c copy outputs/clip.mp4
```

### Transcode to a different format
```bash
ffmpeg -i input.mov -c:v libx264 -c:a aac outputs/output.mp4
```

### Extract a thumbnail at a timestamp
```bash
ffmpeg -ss 00:00:05 -i input.mp4 -frames:v 1 outputs/thumb.jpg
```

### Compress audio
```bash
ffmpeg -i input.wav -c:a libmp3lame -b:a 128k outputs/compressed.mp3
```

## pandoc — Document conversion

### Markdown to PDF
```bash
pandoc input.md -o outputs/output.pdf
```

### Markdown to DOCX
```bash
pandoc input.md -o outputs/output.docx
```

### DOCX to HTML
```bash
pandoc input.docx -o outputs/output.html
```

### DOCX to plain text
```bash
pandoc input.docx -t plain -o outputs/output.txt
```

### HTML to PDF (requires wkhtmltopdf or weasyprint as fallback)
```bash
pandoc input.html -o outputs/output.pdf
```

## ImageMagick — Image processing

Use `magick` (v7) or `convert` (v6). The binary name varies by sandbox image; prefer `magick` and fall back:

```bash
MAGICK=$(command -v magick 2>/dev/null || command -v convert 2>/dev/null || echo "")
if [ -z "$MAGICK" ]; then
  echo "ImageMagick not available" >&2; exit 1
fi
```

### Resize image
```bash
"$MAGICK" input.jpg -resize 800x600 outputs/resized.jpg
```

### Convert format
```bash
"$MAGICK" input.png outputs/output.webp
```

### Batch resize all JPEGs
```bash
mkdir -p outputs
for f in *.jpg; do
  "$MAGICK" "$f" -resize 1200x outputs/"${f%.jpg}_resized.jpg"
done
```

### Composite/watermark
```bash
"$MAGICK" base.png -gravity SouthEast watermark.png -composite outputs/watermarked.png
```

## jq — JSON transformation

### Extract a field
```bash
jq '.users[].name' input.json > outputs/names.txt
```

### Filter and reshape
```bash
jq '[.[] | select(.active == true) | {id, email}]' input.json > outputs/active_users.json
```

### Merge two JSON files
```bash
jq -s '.[0] * .[1]' file1.json file2.json > outputs/merged.json
```

## Archive tools

### Create a zip archive
```bash
zip -r outputs/archive.zip folder_to_zip/
```

### Create a tar.gz archive
```bash
tar -czf outputs/archive.tar.gz folder_to_zip/
```

### Extract a zip archive
```bash
unzip input.zip -d outputs/extracted/
```

### List archive contents without extracting
```bash
unzip -l input.zip
```

## Error handling pattern

Always check for missing binaries and exit cleanly:

```bash
#!/usr/bin/env bash
set -euo pipefail

if ! command -v ffmpeg &>/dev/null; then
  echo "Error: ffmpeg is not installed in this sandbox." >&2
  exit 1
fi

mkdir -p outputs
# ... rest of script
```

## systemPackages declaration

When your script needs a binary that might not be pre-installed, declare it in the `systemPackages` array so the operator is informed:

```json
{
  "language": "bash",
  "systemPackages": ["ffmpeg", "pandoc"]
}
```

This is a declaration, not an install — the runner surfaces a clean error if the binary is absent, which the model can then relay to the user.
