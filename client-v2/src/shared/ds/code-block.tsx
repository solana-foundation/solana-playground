import { mergeClass } from "@solana/ui/class-name";
import { useState } from "react";

import { highlight } from "@/components/CodeBlock/highlight";
import { useAsyncEffect } from "@/hooks";
import { resolveColor } from "@/shared/lib/css-color";
import { usePgTheme } from "@/shared/lib/hooks/use-pg-theme";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { PgTheme, resolveTextMateTheme } from "@/utils";

import { CopyButton } from "./copy-button";

export interface CodeBlockProps {
  /** Code */
  children: string;
  /** Language or alias; none, or one shiki does not bundle, shows the code plain */
  lang?: string;
  className?: string;
}

/*
 * A block of code, highlighted, with a copy button over its corner: the
 * design system's look for `components/CodeBlock` (which the areas not moved
 * yet keep). The colours are the editor's (`--code-*`, F4's `CODE_COLORS`),
 * so a block reads as the editor does.
 *
 * The horizontal scrollbar's height is always kept (`overflow-x-scroll`): a
 * classic bar takes room, so one that came in as a streamed line outgrew the
 * block moved everything below it (HOO-2694). The bar is drawn with
 * `::-webkit-scrollbar`, as `pg-scrollbar` draws it, so Chromium and Safari
 * keep it classic; `scrollbar-width` would turn those rules off. The wrapper keeps the `group`
 * class, which the reveal of the copy button and `assistant-code-stream`
 * both read.
 */
const BLOCK =
  "group relative min-w-0 rounded-card bg-emphasized [&_pre]:overflow-x-scroll [&_pre]:overflow-y-hidden [&_pre]:rounded-card [&_pre]:p-lg [&_pre]:type-mono-code [&_code]:type-mono-code [&_pre::-webkit-scrollbar]:h-2 [&_pre::-webkit-scrollbar-track]:bg-transparent [&_pre::-webkit-scrollbar-thumb]:rounded-full [&_pre::-webkit-scrollbar-thumb]:bg-(--surface-track-strong)";

/** Shown on hover or focus; always on a touch screen, which has no hover */
const COPY =
  "absolute end-(--padding-xs) top-(--padding-xs) opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100";

function CodeBlock({ lang, children: code, className }: CodeBlockProps) {
  return (
    <div data-slot="code-block" className={mergeClass(BLOCK, className)}>
      <div className={COPY}>
        <CopyButton
          value={code}
          variant="raised"
          onError={reportButtonFailure("copy")}
        />
      </div>
      <Code lang={lang}>{code}</Code>
    </div>
  );
}

const Code = ({ children, lang }: Omit<CodeBlockProps, "className">) => {
  const [html, setHtml] = useState("");

  const theme = usePgTheme();

  useAsyncEffect(async () => {
    if (lang) {
      const highlightedHtml = await highlight(
        children,
        lang,
        resolveTextMateTheme(
          PgTheme.convertToTextMateTheme(theme),
          resolveColor
        )
      );
      setHtml(highlightedHtml);
    } else {
      setHtml("");
    }
  }, [children, lang, theme]);

  if (!html) return <pre>{children}</pre>;

  return <div dangerouslySetInnerHTML={{ __html: html }} />;
};

export { CodeBlock };
