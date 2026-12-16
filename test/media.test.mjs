import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AUDIO_FORMATS,
  buildMediaParts,
  hasMediaParts,
  mediaItemSchema,
  mediaSchema,
  MAX_MEDIA_ITEMS,
  withMedia,
} from "../dist/media.js";

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n0kAAAAASUVORK5CYII=";

test("withMedia preserves the original state untouched when no media is supplied", () => {
  for (const media of [undefined, []]) {
    const state = { claims: [{ id: "claim0", text: "A" }] };
    assert.equal(withMedia(state, media), state);
  }
});

test("withMedia normalizes text, image, audio, video, and PDF parts at top level", () => {
  const media = [
    { type: "text", text: "OCR: total $12.00", label: "ocr" },
    { type: "image", data: PNG_B64, mime_type: "image/png", detail: "high", label: "receipt" },
    { type: "audio", data: "UklGRg==", format: "wav", label: "call" },
    { type: "video", data: "data:video/mp4;base64,AAAA", label: "clip" },
    { type: "pdf", data: "JVBERi0=", filename: "invoice.pdf", label: "pdf" },
  ];
  assert.equal(mediaSchema.safeParse(media).success, true);
  const state = { claims: ["A"], evidence: ["B"] };
  const out = withMedia(state, media);
  assert.equal(Array.isArray(out), true);
  assert.equal(out[0], state);
  assert.equal(out[1], "ocr:\nOCR: total $12.00");
  assert.equal(out[2], "Attachment 2 (receipt):");
  assert.deepEqual(out[3], {
    type: "image_url",
    image_url: { url: `data:image/png;base64,${PNG_B64}`, detail: "high" },
  });
  assert.equal(out[4], "Attachment 3 (call):");
  assert.deepEqual(out[5], { type: "input_audio", input_audio: { data: "UklGRg==", format: "wav" } });
  assert.equal(out[6], "Attachment 4 (clip):");
  assert.deepEqual(out[7], { type: "video_url", video_url: { url: "data:video/mp4;base64,AAAA" } });
  assert.equal(out[8], "Attachment 5 (pdf):");
  assert.deepEqual(out[9], {
    type: "file",
    file: { file_data: "data:application/pdf;base64,JVBERi0=", filename: "invoice.pdf" },
  });
  assert.equal(hasMediaParts(out), true);
  assert.equal(hasMediaParts(state), false);
});

test("buildMediaParts infers audio formats and media defaults", () => {
  const media = [
    { type: "audio", data: "data:audio/x-wav;base64,UklGRg==" },
    { type: "audio", url: "https://example.org/recordings/call.ogg?download=1" },
    { type: "video", data: "AAAA" },
    { type: "image", url: "https://example.org/photo.jpg" },
    { type: "pdf", url: "https://example.org/invoice.pdf" },
  ];
  assert.equal(mediaSchema.safeParse(media).success, true);
  const parts = buildMediaParts(media);
  assert.deepEqual(parts[0], { type: "input_audio", input_audio: { data: "UklGRg==", format: "wav" } });
  assert.deepEqual(parts[1], { type: "input_audio", input_audio: { data: "https://example.org/recordings/call.ogg?download=1", format: "ogg" } });
  assert.deepEqual(parts[2], { type: "video_url", video_url: { url: "data:video/mp4;base64,AAAA" } });
  assert.deepEqual(parts[3], { type: "image_url", image_url: { url: "https://example.org/photo.jpg" } });
  assert.deepEqual(parts[4], { type: "file", file: { file_data: "https://example.org/invoice.pdf" } });
});

test("media schema rejects ambiguous or malformed media", () => {
  const bad = [
    { type: "image", data: PNG_B64, url: "https://example.org/x.png", mime_type: "image/png" },
    { type: "image", data: PNG_B64 },
    { type: "image", data: PNG_B64, mime_type: "application/pdf" },
    { type: "audio", data: "UklGRg==" },
    { type: "audio", data: "UklGRg==", format: "mp3.exe" },
    { type: "audio", url: "http://example.org/a.wav", format: "wav" },
    { type: "video", url: "http://example.org/a.mp4" },
    { type: "pdf", data: "data:text/plain;base64,SGk=" },
    { type: "video", data: "AAAA", mime_type: "audio/wav" },
  ];
  for (const item of bad) assert.equal(mediaItemSchema.safeParse(item).success, false, JSON.stringify(item));
  assert.equal(mediaSchema.safeParse(Array.from({ length: MAX_MEDIA_ITEMS + 1 }, () => ({ type: "text", text: "x" }))).success, false);
  assert.throws(() => buildMediaParts([{ type: "image", data: "not base64!!", mime_type: "image/png" }]), /invalid base64/i);
  assert.throws(() => buildMediaParts([{ type: "audio", data: "UklGRg==" }]), /requires format/i);
  for (const format of AUDIO_FORMATS) {
    assert.equal(mediaItemSchema.safeParse({ type: "audio", data: "UklGRg==", format }).success, true, format);
  }
});

test("hasMediaParts only detects top-level media content parts", () => {
  assert.equal(hasMediaParts([{ type: "image_url", image_url: { url: "x" } }]), true);
  assert.equal(hasMediaParts([{ type: "input_audio", input_audio: {} }]), true);
  assert.equal(hasMediaParts([{ type: "video_url", video_url: {} }]), true);
  assert.equal(hasMediaParts([{ type: "file", file: {} }]), true);
  assert.equal(hasMediaParts([{ type: "text", text: "x" }]), false);
  assert.equal(hasMediaParts({ type: "image_url" }), false);
  assert.equal(hasMediaParts(None()), false);
});

function None() { return undefined; }
