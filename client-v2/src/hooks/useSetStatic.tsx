import type { Dispatch, SetStateAction } from "react";
import { useEffect } from "react";

export const useSetStatic = (
  eventName: string,
  set: Dispatch<SetStateAction<any>>
) => {
  useEffect(() => {
    const handle = (e: UIEvent & { detail: any }) => {
      set(e.detail);
    };

    document.addEventListener(eventName, handle as EventListener);
    return () =>
      document.removeEventListener(eventName, handle as EventListener);
  }, [eventName, set]);
};
