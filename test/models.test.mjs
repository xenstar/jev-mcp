import assert from "node:assert/strict";
import { test } from "node:test";
import { cloudflareModelSlug, isJevModel, openrouterModelSlug, resolveModelProfile } from "../dist/models.js";

test("OpenRouter mapping preserves bare Jev aliases and passes provider-qualified slugs through", () => {
  assert.equal(openrouterModelSlug("jev-latest"), "~typesafe/jev-latest");
  assert.equal(openrouterModelSlug("typesafe/jev-latest"), "~typesafe/jev-latest");
  assert.equal(openrouterModelSlug("~typesafe/jev-latest"), "~typesafe/jev-latest");
  assert.equal(openrouterModelSlug("jev"), "typesafe/jev");
  assert.equal(openrouterModelSlug("jev-1.14"), "typesafe/jev-1.14");
  assert.equal(openrouterModelSlug("jev-1.16.0"), "typesafe/jev-1.16");
  assert.equal(openrouterModelSlug("typesafe/jev-1.13"), "typesafe/jev-1.13");
  assert.equal(openrouterModelSlug("google/gemini-decision-1"), "google/gemini-decision-1");
  assert.equal(openrouterModelSlug("perplexity/pplx-decider-flash-v1.3:free"), "perplexity/pplx-decider-flash-v1.3:free");
  assert.equal(openrouterModelSlug("cloudflare/clef-2"), "cloudflare/clef-2");
  assert.equal(openrouterModelSlug("~google/gemini-decision-1"), "~google/gemini-decision-1");
  assert.equal(openrouterModelSlug("~google/gemini-decision-latest"), "~google/gemini-decision-latest");
  assert.equal(openrouterModelSlug("vendor/unknown"), "vendor/unknown");
});

test("Cloudflare mapping keeps Jev and routes Clef models", () => {
  assert.equal(cloudflareModelSlug("jev-latest"), "typesafe/jev");
  assert.equal(cloudflareModelSlug("jev-1.14"), "typesafe/jev-1.14");
  assert.equal(cloudflareModelSlug("jev-1.16.0"), "typesafe/jev-1.16");
  assert.equal(cloudflareModelSlug("typesafe/jev-1.13"), "typesafe/jev-1.13");
  assert.equal(cloudflareModelSlug("clef"), "@cf/cloudflare/clef");
  assert.equal(cloudflareModelSlug("clef-flash"), "@cf/cloudflare/clef-flash");
  assert.equal(cloudflareModelSlug("cloudflare/clef-flash"), "@cf/cloudflare/clef-flash");
  assert.equal(cloudflareModelSlug("@cf/cloudflare/clef"), "@cf/cloudflare/clef");
  assert.equal(cloudflareModelSlug("vendor/unknown"), "vendor/unknown");
});

test("model profiles label verified, available, and unverified models", () => {
  for (const jev of ["jev-latest", "jev", "jev-1.14", "jev-1.16.0", "typesafe/jev-latest", "typesafe/jev-1.13-20260917", "~typesafe/jev-latest"]) {
    assert.equal(isJevModel(jev), true, jev);
    assert.equal(resolveModelProfile(jev).status, "verified", jev);
  }
  assert.equal(resolveModelProfile("google/gemini-decision-1").status, "available");
  assert.equal(resolveModelProfile("~google/gemini-decision-1").status, "available");
  assert.equal(resolveModelProfile("perplexity/pplx-decider-flash-v1.3:free").status, "available");
  assert.equal(resolveModelProfile("clef-flash").status, "available");
  assert.equal(resolveModelProfile("cloudflare/clef-2").status, "available");
  assert.equal(resolveModelProfile("liquid/d1.3-ultra").status, "verified");
  assert.equal(resolveModelProfile("~google/gemini-decision-latest").status, "verified");
  assert.equal(resolveModelProfile("google/gemini-decision-2").status, "verified");
  assert.equal(resolveModelProfile("~google/gemini-decision-2").status, "verified");
  assert.equal(resolveModelProfile("google/gemini-decision-2-20261215").status, "verified");
  assert.equal(resolveModelProfile("nace-ai/drex-v2.0").status, "available");
  assert.equal(resolveModelProfile("vendor/unknown-model").status, "unverified");
  assert.equal(resolveModelProfile("unknown-bare").status, "unverified");
});
