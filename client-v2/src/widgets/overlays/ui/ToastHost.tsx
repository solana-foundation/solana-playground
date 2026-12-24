import {
  RiAlertFill,
  RiCheckboxCircleFill,
  RiErrorWarningFill,
  RiInformationFill,
} from "@remixicon/react";
import { Toast } from "@solana/ui/toast";
import type { ErrorInfo, ReactNode } from "react";
import { Component, useCallback, useEffect, useState } from "react";

import { useSetStatic } from "@/hooks/useSetStatic";
import { useIsMobile } from "@/shared/lib/hooks/use-mobile";
import { RAIL_WIDTH } from "@/shared/lib/hooks/use-viewport";
import { uuid } from "@/shared/lib/ids";
import { createLogger } from "@/shared/lib/logger";
import { setStaleReleaseNotice } from "@/shared/lib/stale-release";
import { setStorageLostNotice } from "@/shared/lib/storage-lost";
import { TOAST_ATTRIBUTE, TOASTER_ATTRIBUTE } from "@/shared/lib/toast-layer";
import type { Elementable } from "@/utils/types";
import type {
  ToastId,
  ToastOptions,
  ToastRequest,
  ToastTone,
} from "@/utils/view";
import { PgView } from "@/utils/view";
import { DEFAULT_TOAST_DURATION } from "@/utils/view";

import { overlayTelemetry } from "../model/telemetry";
import StaleReleaseToast from "./StaleReleaseToast";
import StorageLostToast from "./StorageLostToast";

const log = createLogger("overlays:toast-host");

/** How long the toast stays; a duration that is not a positive number is a mistake, and gets the default */
const durationOf = (name: string, duration: ToastOptions["duration"]) => {
  if (duration === "persistent") return Infinity;
  if (duration === undefined) return DEFAULT_TOAST_DURATION;
  if (Number.isFinite(duration) && duration > 0) return duration;
  log.warn("toast duration is not a positive number", {
    context: { name, duration: String(duration) },
  });
  return DEFAULT_TOAST_DURATION;
};

/** A name to log for a toast's component; never its source */
const componentName = (elementable: Elementable<any>) => {
  if (typeof elementable === "function") return elementable.name || "anonymous";
  return "element";
};

/** A tone's feedback icon: always the Fill glyph, as the design system's own toasts */
const TONE_ICON: Record<ToastTone, ReactNode> = {
  info: <RiInformationFill aria-hidden="true" className="text-info" />,
  success: <RiCheckboxCircleFill aria-hidden="true" className="text-success" />,
  warning: <RiAlertFill aria-hidden="true" className="text-warning" />,
  danger: <RiErrorWarningFill aria-hidden="true" className="text-danger" />,
};

/** What the host keeps with each toast: the rendered content and its bar */
type ToastData = {
  content: ReactNode;
  tone?: ToastTone;
  /** Milliseconds, or `Infinity` for a toast that stays until closed */
  duration: number;
};

/**
 * Keeps a toast that throws while rendering from taking the app with it:
 * the failure is reported and the toast closes.
 */
class ToastBoundary extends Component<
  { name: string; onFail: () => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    log.error(error, {
      report: true,
      context: { name: this.props.name, componentStack: info.componentStack },
    });
    this.props.onFail();
  }

  override render() {
    return this.state.failed ? undefined : this.props.children;
  }
}

/** The toasts the manager holds, newest first, each with its Close */
const Toasts = () => {
  const { toasts } = Toast.useToastManager<ToastData>();
  return (
    <>
      {toasts.map((toast) => {
        const data = toast.data;
        return (
          <Toast.Root
            key={toast.id}
            toast={toast}
            {...{ [TOAST_ATTRIBUTE]: "" }}
          >
            <Toast.Content>
              {data?.tone && TONE_ICON[data.tone]}
              {/* A div, not the part's paragraph: a toast's content may hold
              blocks of its own */}
              <Toast.Description
                render={<div />}
                className="min-w-0 flex-1 type-body-sm text-strong"
              >
                {data?.content}
              </Toast.Description>
              <Toast.Close />
            </Toast.Content>
          </Toast.Root>
        );
      })}
    </>
  );
};

/**
 * Renders the toasts sent with `PgView.setToast` with the design system's
 * `Toast`, from a toast manager the host owns, at the bottom left and clear
 * of the rail.
 *
 * The toasts sit above the dialogs and the Sheets (the design system's
 * `--z-toast`: over the old kit's `z-50` and the DS's dialogs at
 * `--z-overlay` and menus at `--z-floating`), in Base UI's portal on the
 * body as they are: the app's frame is its own stacking context (`isolate`
 * in Flow), and toasts left inside it stayed under any dialog's backdrop
 * whatever their z-index. A toast must stay visible and usable whatever is
 * open, a persistent one included. An old-kit modal layer sets
 * `pointer-events: none` on the body, so the viewport turns it back on. A
 * click on a toast over a dialog would count as outside it, so both dialog
 * frames ignore one (`isInsideToast`). The stock Sheets the layout shell
 * renders (the assistant's, the phone's Files) have no such guard: a click
 * on a toast over an open one closes it.
 */
export const ToastHost = () => {
  // Below this width the phone's pager shows, and there is no rail to clear
  const noRail = useIsMobile();
  const [manager] = useState(() => Toast.createToastManager<ToastData>());

  const show = useCallback(
    ({ elementable, props }: ToastRequest) => {
      const options = props?.options;
      if (!options?.name) {
        log.warn("toast without a name", {
          context: { elementable: componentName(elementable) },
        });
      }
      const name = options?.name ?? "unnamed";
      // A random small int could repeat and silently replace a live toast
      const id = String(options?.id ?? uuid());

      const duration = durationOf(name, options?.duration);
      const tone = options?.tone;
      // The component gets the toast's id, so it can close itself. A toast
      // added again by its id replaces the one shown and restarts its timer
      manager.add({
        id,
        // `0` is Base UI's "until closed"
        timeout: Number.isFinite(duration) ? duration : 0,
        priority: tone === "danger" ? "high" : "low",
        data: {
          tone,
          duration,
          content: (
            <ToastBoundary name={name} onFail={() => manager.close(id)}>
              {PgView.normalizeElement(elementable, {
                ...props?.componentProps,
                id: options?.id ?? id,
              })}
            </ToastBoundary>
          ),
        },
      });
      overlayTelemetry.track("overlay_toast_shown", { name });
    },
    [manager]
  );

  useSetStatic(PgView.events.TOAST_SET, show);
  useSetStatic(PgView.events.TOAST_CLOSE, (id?: ToastId) => {
    manager.close(id === undefined ? undefined : String(id));
  });
  // A chunk of an older release the page will not reload for by itself
  useEffect(
    () =>
      setStaleReleaseNotice((reload) =>
        show({
          elementable: StaleReleaseToast,
          props: {
            componentProps: { reload },
            options: {
              name: "stale-release",
              id: "stale-release",
              duration: "persistent",
            },
          },
        })
      ),
    [show]
  );
  // The files database gone under the page: nothing is saved until a reload
  useEffect(
    () =>
      setStorageLostNotice((cause, reload) =>
        show({
          elementable: StorageLostToast,
          props: {
            componentProps: { cause, onReload: reload },
            options: {
              name: "storage-lost",
              id: "storage-lost",
              duration: "persistent",
            },
          },
        })
      ),
    [show]
  );

  return (
    <Toast.Provider toastManager={manager}>
      <Toast.Portal>
        <Toast.Viewport
          {...{ [TOASTER_ATTRIBUTE]: "" }}
          className="pointer-events-auto start-4 end-auto"
          // The rail is a desktop part; a phone has the pager instead
          style={{
            insetInlineStart: noRail ? "1rem" : `calc(${RAIL_WIDTH} + 1rem)`,
          }}
        >
          <Toasts />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
};
