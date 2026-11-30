import { createLogger } from "@/shared/lib/logger";

const log = createLogger("dom:translate-guard");

/**
 * Keeps React alive on a page the browser has translated.
 *
 * Chrome's page translation (and extensions like it) swaps each text node
 * React rendered for `<font>` elements and leaves the original detached.
 * React still holds the old node, so its next `removeChild` or
 * `insertBefore` around that text throws `NotFoundError` and the whole tree
 * unmounts. This makes those two calls tolerate a node that has already left
 * its parent: a removal of it is skipped, an insertion before it appends
 * instead. A call on a real child goes to the browser unchanged. The first
 * mismatch of a page is reported once, so the rate stays visible without
 * flooding error tracking.
 *
 * The workaround React's maintainers point to:
 * https://github.com/facebook/react/issues/11538
 *
 * @returns a function restoring the browser's own methods
 */
export const installTranslateGuard = () => {
  const proto = Node.prototype;
  const { removeChild, insertBefore } = proto;
  let reported = false;

  const report = (call: string) => {
    if (reported) return;
    reported = true;
    log.warn(`${call} on a node no longer in its parent; page translated?`, {
      report: true,
      context: {
        translated: document.documentElement.className.includes("translated"),
      },
    });
  };

  proto.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (child.parentNode !== this) {
      report("removeChild");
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
    if (child && child.parentNode !== this) {
      report("insertBefore");
      // eslint-disable-next-line unicorn/no-null -- the DOM API's "append"
      return insertBefore.call(this, node, null) as T;
    }
    return insertBefore.call(this, node, child) as T;
  };

  return () => {
    proto.removeChild = removeChild;
    proto.insertBefore = insertBefore;
  };
};
