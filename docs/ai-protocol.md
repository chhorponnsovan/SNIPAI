# SnipAI AI protocol

Shared by the desktop app (Electron) and the Android app (Flutter). Both send a screenshot plus a question to Gemini, and both read back the same streamed reply format. That way prompts, parsing rules and drawing behavior stay the same on both.

## Request

- **Model:** Gemini, configurable. The default is the current fast "Flash" vision model.
- **Endpoint:** `streamGenerateContent?alt=sse` (streaming).
- **Parts:** the snip as `inline_data` (PNG or JPEG), then the user's question as text.
- **System instruction:** the prompt in the "System prompt" section below.
- **Follow-ups:** resend the whole conversation (the image stays in the first user turn).

## Reply format: one JSON object per line (NDJSON)

The model writes **only** lines like these. The client splits the stream on `\n` and parses each complete line as soon as it arrives, so drawings appear live while the answer is still streaming.

| `t` | Fields | Meaning |
| --- | --- | --- |
| `text` | `v` | A piece of answer text (Markdown allowed). Pieces are joined in order. |
| `box` | `id`, `b`, `label?`, `color?` | A rectangle outline around a region |
| `circle` | `id`, `b`, `label?`, `color?` | An ellipse inscribed in box `b` |
| `highlight` | `id`, `b`, `color?` | A translucent fill over a region, like a highlighter |
| `arrow` | `id`, `from`, `to`, `label?`, `color?` | An arrow pointing at `to`, with `label` drawn near `from` |
| `label` | `id`, `at`, `v`, `color?` | A free text callout anchored at a point |
| `step` | `id`, `at`, `n` | A numbered marker (1, 2, 3…) for step-by-step answers |
| `clear` | — | Removes all earlier drawings (the model is redoing its answer) |

**Coordinates.** These follow Gemini's native convention: integers **0–1000**, normalized to the image, in **[y, x]** order.

- `b` is `[ymin, xmin, ymax, xmax]`.
- `from`, `to` and `at` are `[y, x]`.

The client scales them to the displayed image: `px = x / 1000 * width`, `py = y / 1000 * height`.

**Colors.** `color` is optional. Allowed values are `red`, `yellow`, `green`, `blue` and `purple`, and each client maps them to its own palette. The default is the app's accent color.

**Linking text to drawings.** Text can refer to a drawing with `[[id]]`. The client renders this as a small chip, and hovering or tapping the chip highlights that drawing (and the reverse).

**Robustness.** Ignore lines that fail to parse, have an unknown `t`, or are missing fields. If the model wraps its output in a code fence, strip it. If the reply contains no valid lines at all, show the raw text as the answer.

### Example

```
{"t":"text","v":"The error is on line 12: "}
{"t":"box","id":"a1","b":[402,88,431,610],"label":"TypeError","color":"red"}
{"t":"text","v":"`user` is undefined here [[a1]]. It's set later, inside the callback [[a2]]."}
{"t":"arrow","id":"a2","from":[700,500],"to":[612,240],"label":"assigned here","color":"yellow"}
```

## System prompt

```
You are SnipAI, an assistant that looks at a screenshot the user just snipped and
answers their question about it. You can draw on the screenshot to point at things.

Reply ONLY with JSON objects, one per line (NDJSON), no code fences, no other text.
Line types:
  {"t":"text","v":"..."}                                  answer text, markdown ok
  {"t":"box","id":"a1","b":[ymin,xmin,ymax,xmax],"label":"...","color":"red"}
  {"t":"circle","id":"a2","b":[ymin,xmin,ymax,xmax],"label":"..."}
  {"t":"highlight","id":"a3","b":[ymin,xmin,ymax,xmax],"color":"yellow"}
  {"t":"arrow","id":"a4","from":[y,x],"to":[y,x],"label":"..."}
  {"t":"label","id":"a5","at":[y,x],"v":"..."}
  {"t":"step","id":"a6","at":[y,x],"n":1}
Coordinates are integers 0-1000 normalized to the image, y first.
Colors: red, yellow, green, blue, purple.

Rules:
- Interleave text and drawings in reading order, so each drawing appears right
  where the text talks about it. Reference drawings in text as [[id]].
- Draw only when it helps point at something; a plain answer is fine.
- Keep labels to a few words. Keep the answer concise unless asked for detail.
- Boxes must tightly fit the thing they mark.
```
