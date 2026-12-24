import { RiUserLine } from "@remixicon/react";
import { Avatar } from "@solana/ui/avatar";
import { mergeClass } from "@solana/ui/class-name";

interface AccountAvatarProps {
  image: string | undefined;
  /** A feedback send is in flight: a halo pulses behind the avatar */
  sending: boolean;
  /** Without a photo, the account's initials; signed out, none */
  initials?: string;
  className?: string;
}

/** Up to two initials of a name: "Ada Lovelace" reads "AL", "ada" reads "A" */
export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");

/**
 * The account's avatar: its photo, or the DS avatar's fallback state (the
 * design lead's, 2 Dec), its grey disc with the initials, or a user icon when
 * nobody is signed in. The halo says a send is still going; it pulses as the
 * DS's running dot does, which reduced motion keeps. The DS avatar's own size
 * class is not replaced by `className`, so a row sets the size from outside
 * (`[&_[data-slot=avatar]]:size-*`).
 */
const AccountAvatar = ({
  image,
  sending,
  initials,
  className,
}: AccountAvatarProps) => (
  <span className="relative inline-flex shrink-0">
    {sending && (
      <span
        aria-hidden="true"
        data-slot="feedback-pulse"
        className="pointer-events-none absolute -inset-1 animate-[ds-progress-pulse_var(--timing-skeleton)_var(--easing-ease)_infinite] rounded-full bg-brand-subtle"
      />
    )}
    <Avatar.Root
      data-slot="avatar"
      // The name is beside it (the DS Avatar's accessibility notes)
      aria-hidden="true"
      className={mergeClass("size-6", className)}
    >
      <Avatar.Image src={image} alt="" />
      <Avatar.Fallback data-slot="avatar-fallback">
        {initials || <RiUserLine aria-hidden className="size-icon-sm" />}
      </Avatar.Fallback>
    </Avatar.Root>
  </span>
);

export default AccountAvatar;
