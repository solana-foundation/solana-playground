import { createLogger } from "@/shared/lib/logger";

const log = createLogger("dom:translate-guard");

/**
 * Chrome marks a page it translated with `translated-ltr`/`translated-rtl` on
 * `<html>`. Only those two count, since other classes may merely contain the
 * word; a translator that leaves no mark is reported like any other mismatch.
 */
const isTranslated = () => {
  const { classList } = document.documentElement;
  return (
    classList.contains("translated-ltr") || classList.contains("translated-rtl")
  );
};

/**
 * Whether `child` is a node page translation took from under `parent`: not
 * its child, and either detached (Chrome swaps the text node out) or a text
 * node (a translator that wraps the text in place). An element that moved to
 * another live parent is a real bug and still throws.
 */
const isStale = (parent: Node, child: Node) =>
  child.parentNode !== parent &&
  (child.parentNode === null || child.nodeType === Node.TEXT_NODE);

let uninstall: (() => void) | undefined;

/**
 * Keeps React alive on a page the browser has translated.
 *
 * Chrome's page translation (and extensions like it) swaps each text node
 * React rendered for `<font>` elements and leaves the original detached.
 * React still holds the old node, so its next `removeChild` or
 * `insertBefore` around that text throws `NotFoundError` and the whole tree
 * unmounts. This makes those two calls tolerate such a stale node: a removal
 * of it is skipped, so its translated copy stays on screen until its parent
 * re-renders, and an insertion before it appends instead, so the new node
 * may sit out of order. Every other call goes to the browser unchanged.
 *
 * Each kind of mismatch (the call, on a translated page or not) is logged
 * once per page with the nodes involved, never their text. On a translated
 * page the mismatch is expected and tolerated, so it stays a breadcrumb and
 * translation does not drown real reports; on an untranslated one it points at
 * an extension or a bug of ours and is reported.
 *
 * Based on the workaround in React issue 11538
 * (https://github.com/facebook/react/issues/11538#issuecomment-417504600),
 * which drops the insertion instead of appending it.
 *
 * @returns a function restoring the browser's own methods; a second install
 * changes nothing and returns the first one's
 */
export const installTranslateGuard = () => {
  if (uninstall) return uninstall;

  const proto = Node.prototype;
  const { removeChild, insertBefore } = proto;
  const reported = new Set<string>();

  const report = ({
    call,
    parent,
    child,
  }: {
    call: string;
    parent: Node;
    child: Node;
  }) => {
    const translated = isTranslated();
    const kind = `${call}:${translated}`;
    if (reported.has(kind)) return;
    reported.add(kind);
    log.warn(`${call} skipped a node React no longer owns`, {
      report: !translated,
      context: {
        translated,
        parent: parent.nodeName,
        node: child.nodeName,
        detached: child.parentNode === null,
      },
    });
  };

  proto.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (isStale(this, child)) {
      report({ call: "removeChild", parent: this, child });
      return child;
    }
    return removeChild.call(this, child) as T;
  };

  // eslint-disable-next-line max-params -- `this` plus the DOM's own two
  proto.insertBefore = function <T extends Node>(
    this: Node,
    node: T,
    child: Node | null
  ): T {
    if (child && isStale(this, child)) {
      report({ call: "insertBefore", parent: this, child });
      // eslint-disable-next-line unicorn/no-null -- the DOM API's "append"
      return insertBefore.call(this, node, null) as T;
    }
    return insertBefore.call(this, node, child) as T;
  };

  uninstall = () => {
    proto.removeChild = removeChild;
    proto.insertBefore = insertBefore;
    uninstall = undefined;
  };
  return uninstall;
};
