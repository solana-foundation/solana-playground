// `moduleResolution: "node"` ignores package `exports`; these types cannot sit in tsconfig `paths`, which webpack and vitest resolve runtime imports through
declare module "cn/config" {
  export * from "cn/dist/config";
}

declare module "@shadcn/react/message-scroller" {
  export * from "@shadcn/react/dist/message-scroller";
}

// The Solana design system's entry points (docs/design-system.md): one line
// each. Every entry docs/design-system-migration.md maps to is declared here
// up front, so area sessions moving in parallel need not all edit this file;
// an entry the guide does not name is added with its first import
declare module "@solana/ui/accordion" {
  export * from "@solana/ui/dist/accordion";
}

declare module "@solana/ui/alert" {
  export * from "@solana/ui/dist/alert";
}

declare module "@solana/ui/alert-dialog" {
  export * from "@solana/ui/dist/alert-dialog";
}

declare module "@solana/ui/autocomplete" {
  export * from "@solana/ui/dist/autocomplete";
}

declare module "@solana/ui/avatar" {
  export * from "@solana/ui/dist/avatar";
}

declare module "@solana/ui/badge" {
  export * from "@solana/ui/dist/badge";
}

declare module "@solana/ui/button" {
  export * from "@solana/ui/dist/button";
}

declare module "@solana/ui/card" {
  export * from "@solana/ui/dist/card";
}

declare module "@solana/ui/chat-event" {
  export * from "@solana/ui/dist/chat-event";
}

declare module "@solana/ui/chat-thread" {
  export * from "@solana/ui/dist/chat-thread";
}

declare module "@solana/ui/checkbox" {
  export * from "@solana/ui/dist/checkbox";
}

declare module "@solana/ui/class-name" {
  export * from "@solana/ui/dist/class-name";
}

declare module "@solana/ui/collapsible" {
  export * from "@solana/ui/dist/collapsible";
}

declare module "@solana/ui/combobox" {
  export * from "@solana/ui/dist/combobox";
}

declare module "@solana/ui/context-menu" {
  export * from "@solana/ui/dist/context-menu";
}

declare module "@solana/ui/dialog" {
  export * from "@solana/ui/dist/dialog";
}

declare module "@solana/ui/drawer" {
  export * from "@solana/ui/dist/drawer";
}

declare module "@solana/ui/field" {
  export * from "@solana/ui/dist/field";
}

declare module "@solana/ui/fieldset" {
  export * from "@solana/ui/dist/fieldset";
}

declare module "@solana/ui/file-upload" {
  export * from "@solana/ui/dist/file-upload";
}

declare module "@solana/ui/form" {
  export * from "@solana/ui/dist/form";
}

declare module "@solana/ui/icon" {
  export * from "@solana/ui/dist/icon";
}

declare module "@solana/ui/input" {
  export * from "@solana/ui/dist/input";
}

declare module "@solana/ui/link" {
  export * from "@solana/ui/dist/link";
}

declare module "@solana/ui/list" {
  export * from "@solana/ui/dist/list";
}

declare module "@solana/ui/menu" {
  export * from "@solana/ui/dist/menu";
}

declare module "@solana/ui/message" {
  export * from "@solana/ui/dist/message";
}

declare module "@solana/ui/message-composer" {
  export * from "@solana/ui/dist/message-composer";
}

declare module "@solana/ui/mode-script" {
  export * from "@solana/ui/dist/mode-script";
}

declare module "@solana/ui/motion-role" {
  export * from "@solana/ui/dist/motion-role";
}

declare module "@solana/ui/popover" {
  export * from "@solana/ui/dist/popover";
}

declare module "@solana/ui/preview-card" {
  export * from "@solana/ui/dist/preview-card";
}

declare module "@solana/ui/progress" {
  export * from "@solana/ui/dist/progress";
}

declare module "@solana/ui/radio" {
  export * from "@solana/ui/dist/radio";
}

declare module "@solana/ui/radio-group" {
  export * from "@solana/ui/dist/radio-group";
}

declare module "@solana/ui/select" {
  export * from "@solana/ui/dist/select";
}

declare module "@solana/ui/separator" {
  export * from "@solana/ui/dist/separator";
}

declare module "@solana/ui/sidebar" {
  export * from "@solana/ui/dist/sidebar";
}

declare module "@solana/ui/spinner" {
  export * from "@solana/ui/dist/spinner";
}

declare module "@solana/ui/steps" {
  export * from "@solana/ui/dist/steps";
}

declare module "@solana/ui/suggestion" {
  export * from "@solana/ui/dist/suggestion";
}

declare module "@solana/ui/surfaces" {
  export * from "@solana/ui/dist/surfaces";
}

declare module "@solana/ui/switch" {
  export * from "@solana/ui/dist/switch";
}

declare module "@solana/ui/tabs" {
  export * from "@solana/ui/dist/tabs";
}

declare module "@solana/ui/textarea" {
  export * from "@solana/ui/dist/textarea";
}

declare module "@solana/ui/toast" {
  export * from "@solana/ui/dist/toast";
}

declare module "@solana/ui/toggle" {
  export * from "@solana/ui/dist/toggle";
}

declare module "@solana/ui/toggle-group" {
  export * from "@solana/ui/dist/toggle-group";
}

declare module "@solana/ui/tooltip" {
  export * from "@solana/ui/dist/tooltip";
}
