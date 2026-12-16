# Second Judge brand kit

Drop-in logo and site-icon assets for the landing page, documentation site, or any future browser surface. All artwork follows the owner-approved bright risograph/sticker direction.

## Files

| File | Size | Use |
| --- | --- | --- |
| `secondjudge-mark.svg` | Vector | Simplified transparent mark for navigation, footer, and modern SVG favicons |
| `favicon.ico` | 16, 32, 48 | Browser fallback favicon |
| `favicon-16x16.png` | 16×16 | Small PNG favicon |
| `favicon-32x32.png` | 32×32 | Standard PNG favicon |
| `favicon-48x48.png` | 48×48 | Desktop shortcut / legacy favicon |
| `apple-touch-icon.png` | 180×180 | iOS home-screen icon, opaque warm-cream ground |
| `icon-192.png` | 192×192 | Web app manifest icon |
| `icon-512.png` | 512×512 | Web app manifest / install icon |
| `site.webmanifest` | JSON | App name, theme color, and manifest icon declarations |

The SVG and browser favicons are a deliberately simplified version of the mark so both speech bubbles and checks survive small sizes. The Apple and manifest icons use the full approved cobalt-shadow sticker mark.

## Landing-page head snippet

Copy the `brand/` folder to the site's public `assets/brand/` path, then add:

```html
<link rel="icon" href="/assets/brand/favicon.ico" sizes="any">
<link rel="icon" href="/assets/brand/secondjudge-mark.svg" type="image/svg+xml">
<link rel="icon" href="/assets/brand/favicon-32x32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png">
<link rel="manifest" href="/assets/brand/site.webmanifest">
<meta name="theme-color" content="#4059FF">
```

For a project-scoped GitHub Pages site, replace `/assets/brand/` with the correct relative prefix or base path.

## Brand colors

- Paper: `#FFF7E8`
- Cobalt: `#4059FF`
- Coral: `#FF6B57`
- Acid lime: `#C7FF4A`
- Sunflower: `#FFD447`
- Ink: `#171717`
