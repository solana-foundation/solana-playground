// The design system's mode script for `public/index.html`, which craco puts
// where the page has `%DS_MODE_SCRIPT%`. It runs before the first paint and
// sets `data-mode` on <html> from the stored choice (`ds-mode`, which
// `applyThemeMode` keeps in step with the app's theme) or the theme's default,
// so a DS area never flashes the wrong mode. It also notes how focus last
// moved (`data-input-modality`), which the DS's field focus rings read.
// A Next app renders the same script with `<ModeScript>` in its layout.
import { readFileSync } from "node:fs";
import { ModeScript } from "@solana/ui/mode-script";

export const DS_MODE_SCRIPT_PLACEHOLDER = "%DS_MODE_SCRIPT%";

/** The theme's default mode, from what `yarn ds-theme` generated */
const readDefaultMode = () => {
  const tokens = JSON.parse(
    readFileSync(new URL("../generated/tokens.json", import.meta.url), "utf8")
  );
  return tokens.$meta.config.modes.default;
};

/** `<script>…</script>`, ready to go in the page's `<head>` */
export const dsModeScriptTag = () => {
  const element = ModeScript({ defaultMode: readDefaultMode() });
  return `<script>${element.props.dangerouslySetInnerHTML.__html}</script>`;
};
