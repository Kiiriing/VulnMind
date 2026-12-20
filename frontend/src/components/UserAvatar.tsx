import { useState } from "react";
import type { User } from "../api/types";

interface AvatarUser {
  name?: string;
  email?: string;
  avatar?: string;
}

/** 取姓名或邮箱前缀的前两个字符作为头像字标。 */
function avatarInitials(user: AvatarUser | null | undefined): string {
  const source = (user?.name?.trim() || user?.email?.split("@")[0] || "?").replace(/\s+/g, "");
  const chars = Array.from(source).slice(0, 2).join("");
  return chars ? chars.toUpperCase() : "?";
}

interface UserAvatarProps {
  user?: User | AvatarUser | null;
  size?: "sm" | "lg" | "xl";
  guest?: boolean;
}

export function UserAvatar({ user, size = "sm", guest = false }: UserAvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = typeof user?.avatar === "string" ? user.avatar.trim() : "";

  if (guest) {
    return (
      <span className={`avatar avatar--${size} avatar--guest`} aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="8.4" r="3.6" />
          <path d="M4.8 19.2c1.5-3.1 4.2-4.6 7.2-4.6s5.7 1.5 7.2 4.6" />
        </svg>
      </span>
    );
  }

  if (src && failedSrc !== src) {
    return (
      <span className={`avatar avatar--${size} avatar--image`} aria-hidden="true">
        <img className="avatar-img" src={src} alt="" onError={() => setFailedSrc(src)} />
      </span>
    );
  }

  return (
    <span className={`avatar avatar--${size}`} aria-hidden="true">
      {avatarInitials(user)}
    </span>
  );
}
