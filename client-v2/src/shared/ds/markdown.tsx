import { RiExternalLinkLine, RiLink } from "@remixicon/react";
import { mergeClass } from "@solana/ui/class-name";
import { Link as DsLink } from "@solana/ui/link";
import type { ComponentProps, ReactNode } from "react";
import { useEffect } from "react";
import ReactMarkdown from "react-markdown";
import { Link as RouterLink } from "react-router";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";

import Img from "@/components/Img";
import { ImageAddress } from "@/shared/lib/image-address";
import { isSameOrigin } from "@/shared/lib/same-origin";
import { PgCommon, PgRouter } from "@/utils";

import { CodeBlock } from "./code-block";

export interface MarkdownProps {
  /** Markdown string */
  children: string;
  /** Set all of it in the code font (`type-mono-code`), as the assistant's replies are */
  codeFontOnly?: boolean;
  /**
   * Take the font and the text colour from the parent, so the text reads as
   * the prose around it does (the tutorial feed's assistant turns)
   */
  inheritFont?: boolean;
  /** Root for the `src` prop (defaults to the current path) */
  rootSrc?: string;
  /** Whether to support URL hashes `<URL>#<HASH>` */
  linkable?: boolean;
  /**
   * Give every heading the id its text gets on GitHub and the docs sites
   * (`rehype-slug`), with no prefix, so a `page#section` address written for
   * the original finds the same heading here. `linkable` has its own,
   * prefixed ids and wins where both are set, for the h1 to h3 that `Header`
   * renders
   */
  headingIds?: boolean;
  className?: string;
}

/*
 * Prose in the design system's type and prose tokens: the DS's look for
 * `components/Markdown`, which the areas not moved yet keep. The same props
 * and the same renderers (links, same-origin images, code blocks, linkable
 * headings), so an area moves by its import.
 *
 * Blocks sit `--prose-paragraph-gap` apart, headings take the prose heading
 * gaps, lists indent by `--prose-list-indent`.
 */
const PROSE = [
  "min-w-0 [overflow-wrap:anywhere]",
  "[&>*+*]:mt-(--prose-paragraph-gap) [&>*+:is(h1,h2,h3,h4,h5,h6)]:mt-(--prose-heading-gap-before) [&>:is(h1,h2,h3,h4,h5,h6)+*]:mt-(--prose-heading-gap-after)",
  "[&_:is(ul,ol)]:ps-(--prose-list-indent) [&_ol]:list-decimal [&_ul]:list-disc [&_li+li]:mt-1 [&_li>:is(ul,ol,p)]:mt-1 [&_li::marker]:text-subtle",
  "[&_blockquote]:border-s-(length:--border-width-indicator) [&_blockquote]:border-default [&_blockquote]:ps-lg [&_blockquote]:text-subtle",
  "[&_:not(pre)>code]:rounded-xs [&_:not(pre)>code]:bg-emphasized [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:type-mono-inline",
  "[&_hr]:border-0 [&_hr]:border-t [&_hr]:border-separator",
  "[&_table]:block [&_table]:w-fit [&_table]:max-w-full [&_table]:overflow-auto [&_table]:border-collapse [&_:is(th,td)]:border [&_:is(th,td)]:border-default [&_:is(th,td)]:px-sm [&_:is(th,td)]:py-2xs [&_th]:text-start",
  "[&_img]:max-w-full",
].join(" ");

/** Headings and strong text by the font the prose is set in */
const FONT = {
  text: "type-body-md text-strong [&_h1]:type-heading-xl [&_h2]:type-heading-lg [&_h3]:type-heading-md [&_:is(h4,h5,h6)]:type-heading-xs [&_:is(strong,b,th)]:font-(--type-body-md-strong-weight)",
  code: "type-mono-code text-strong [&_:is(h1,h2,h3,h4,h5,h6)]:type-mono-md-strong [&_:is(strong,b,th)]:font-(--type-mono-md-strong-weight)",
  inherit: "[&_:is(h1,h2,h3)]:font-(--type-body-md-strong-weight)",
} as const;

/** react-markdown 9 passes one child where 8 passed an array. */
const first = <T,>(v: T | T[]) => (Array.isArray(v) ? v[0] : v);

/**
 * A link in the prose: a route of the app opens in place, anything else in a
 * new tab, marked with the external icon when its content is text
 */
const ProseLink = ({ href = "", children, ...props }: ComponentProps<"a">) => {
  if (href.startsWith("/") && isSameOrigin(href)) {
    return (
      <DsLink render={<RouterLink to={href} />} {...props}>
        {children}
      </DsLink>
    );
  }
  const isText = typeof children === "string" || Array.isArray(children);
  return (
    <DsLink href={href} target="_blank" rel="noopener noreferrer" {...props}>
      {children}
      {isText && (
        <RiExternalLinkLine
          aria-hidden
          className="ms-1 inline-block size-icon-sm align-[-0.2em]"
        />
      )}
    </DsLink>
  );
};

function Markdown({
  rootSrc,
  linkable,
  headingIds,
  codeFontOnly,
  inheritFont,
  className,
  children,
}: MarkdownProps) {
  // Scroll to section if it's linkable
  useEffect(() => {
    if (!linkable) return;

    /** Recursively try to find a parent vertically scrollable element. */
    const findParentScrollableElement = (
      element: HTMLElement | null
    ): HTMLElement | undefined => {
      if (!element) return undefined;
      if (element.scrollHeight > element.clientHeight) return element;
      return findParentScrollableElement(element.parentElement);
    };

    const { dispose } = PgRouter.onDidChangeHash((hash) => {
      if (!hash) return;

      const el = document.getElementById(
        HEADER_ELEMENT_ID_PREFIX + hash.substring(1)
      );
      if (!el) return;

      setTimeout(() => {
        const scrollableEl = findParentScrollableElement(el);
        if (!scrollableEl) return;

        scrollableEl.scrollTo({
          top: el.getBoundingClientRect().top + scrollableEl.scrollTop,
          behavior: "smooth",
        });
      });
    });
    return dispose;
  }, [linkable]);

  let font: keyof typeof FONT = "text";
  if (inheritFont) font = "inherit";
  else if (codeFontOnly) font = "code";

  return (
    <div
      data-slot="markdown"
      className={mergeClass(`${PROSE} ${FONT[font]}`, className)}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={headingIds ? [rehypeSlug] : []}
        components={{
          a: ({ node: _node, ...linkProps }) => <ProseLink {...linkProps} />,

          /**
           * Images. Only images from the app's own origin load: an assistant
           * reply or an imported tutorial may come from outside the app, and
           * an image from another host would be fetched, address and all,
           * with no click. Both the address as written and the one the page
           * loads are checked. Any other image shows as text, and so does
           * one whose address react-markdown's `urlTransform` cleared
           * (`data:`, for one).
           */
          img: ({ src, alt, node: _node, ...imgProps }) => {
            if (!src) return <ImageAddress alt={alt} />;

            const resolved = src.startsWith("/")
              ? src
              : PgCommon.joinPaths(rootSrc ?? PgRouter.location.pathname, src);
            if (!isSameOrigin(src) || !isSameOrigin(resolved)) {
              return <ImageAddress src={src} alt={alt} />;
            }

            return <Img {...imgProps} alt={alt} src={resolved} />;
          },

          /** Code blocks */
          pre: (preProps) => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- react-markdown types the child as an element of unknown props
            const codeProps = first((preProps as any).children).props;
            const lang = codeProps.className?.split("-")?.at(1);
            // A fence with no lines yet (an answer mid-stream) has no child
            const code = first(codeProps.children) ?? "";

            return <CodeBlock lang={lang}>{code}</CodeBlock>;
          },

          /** Section headers */
          h1: ({ node: _node, ...headerProps }) => (
            <Header element="h1" linkable={linkable} {...headerProps} />
          ),
          h2: ({ node: _node, ...headerProps }) => (
            <Header element="h2" linkable={linkable} {...headerProps} />
          ),
          h3: ({ node: _node, ...headerProps }) => (
            <Header element="h3" linkable={linkable} {...headerProps} />
          ),
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}

type HeaderProps = {
  element: "h1" | "h2" | "h3";
  children?: ReactNode;
} & Pick<MarkdownProps, "linkable"> &
  ComponentProps<"h1">;

const Header = ({ element: H, linkable, ...rest }: HeaderProps) => {
  if (!linkable) return <H {...rest} />;

  const hash = PgCommon.toKebabFromTitle(first(rest.children) as string);

  return (
    <div
      onClick={() => (PgRouter.location.hash = hash)}
      className="relative cursor-pointer [&>:first-child]:absolute [&>:first-child]:inset-y-0 [&>:first-child]:-start-6 [&>:first-child]:my-auto [&>:first-child]:opacity-0 [&>:first-child]:transition-opacity [&:hover>:first-child]:opacity-100"
    >
      <RiLink aria-hidden className="size-icon-sm text-subtle" />
      <H {...rest} id={HEADER_ELEMENT_ID_PREFIX + hash} />
    </div>
  );
};

const HEADER_ELEMENT_ID_PREFIX = "md";

export { Markdown };
