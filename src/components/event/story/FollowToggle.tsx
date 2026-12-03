import { useEffect, useRef, useState } from "react";
import { Box, Button, Tooltip } from "@mui/material";
import BookmarkIcon from "@mui/icons-material/Bookmark";
import BookmarkBorderIcon from "@mui/icons-material/BookmarkBorder";
import { useT } from "~/lib/useT";
import { enableDevicePush } from "~/lib/devicePush";
import { apiRequest } from "~/lib/api/client";
import { iconAction } from "./styles";
import { typo } from "./typeScale";

export interface Follow {
  following: boolean;
  /** `ready` once the server has said which; until then the button is disabled. */
  known: Known;
  toggle: () => Promise<void>;
}

type Known = "idle" | "loading" | "failed" | "ready";

/**
 * Follow = the game shows in My Games and its changes reach you. Unfollowing keeps a
 * player's spot on the roster and only stops the notifications (ADR 0003).
 * It reads "Follow game" or "Following", and stays disabled until the server has said which,
 * so a failed lookup never passes for "not following". A tap flips it at once and flips
 * back, with a plain sentence, if the server says no.
 *
 * The state lives in this hook because two controls drive it: the title row's button and the ⋮ sheet's row.
 */
export function useFollow(eventId: string, enabled: boolean, onToast: (message: string) => void, signedIn = true): Follow {
  const t = useT();
  const [following, setFollowing] = useState(false);
  const [known, setKnown] = useState<Known>("loading");
  const busyRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    apiRequest("GET /api/events/{id}/follow", { params: { id: eventId } })
      .then((d) => { if (!alive) return; setFollowing(!!(d as { following?: boolean }).following); setKnown("ready"); })
      .catch(() => alive && setKnown("failed"));
    return () => { alive = false; };
  }, [eventId, enabled]);

  const toggle = async () => {
    if (busyRef.current || known !== "ready") return;
    busyRef.current = true;
    const next = !following;
    setFollowing(next);
    try {
      await apiRequest(next ? "POST /api/events/{id}/follow" : "DELETE /api/events/{id}/follow", { params: { id: eventId } });
      // A device follow has no reminders yet (split 3), so it must not promise them.
      const toastKey = signedIn
        ? (next ? "followedToast" : "unfollowedToast")
        : (next ? "followedDeviceToast" : "unfollowedDeviceToast");
      onToast(t(toastKey));
      if (next && signedIn) {
        // Subscribe this device to push: asks for permission and reports every failure mode.
        const { reason } = await enableDevicePush().catch(() => ({ reason: "error" as const }));
        const problem = { "needs-install": "notifyDeviceNeedsInstall", blocked: "notifyDeviceBlocked", unsupported: "notifyDeviceUnsupported", error: "notifyPushEnableFailed" } as const;
        if (reason && reason in problem) onToast(t(problem[reason as keyof typeof problem]));
      }
    } catch {
      setFollowing(!next);
      onToast(t(next ? "followFailed" : "unfollowFailed"));
    } finally {
      busyRef.current = false;
    }
  };

  return { following, known, toggle };
}

interface ButtonProps {
  follow: Follow;
}

/**
 * Follow, in the title row beside Share and More. An icon button with a tooltip and an accessible name below `md`;
 * the icon and its word from `md` up, where there is room for words. Signed-out visitors follow the same way.
 */
export function FollowButton({ follow }: ButtonProps) {
  const t = useT();
  const following = follow.following;
  const label = t(following ? "followingGame" : "followGame");
  const tip = follow.known === "failed" ? t("followLoadFailed") : label;
  return (
    <Tooltip title={tip}>
      <span>
        <Button
          aria-label={label} onClick={() => void follow.toggle()} disabled={follow.known !== "ready"}
          aria-busy={follow.known === "loading" || undefined}
          sx={{
            ...iconAction, minWidth: 44, px: { xs: 0, md: 1.5 }, width: { xs: 44, md: "auto" }, gap: 0.5, borderRadius: { xs: "50%", md: 999 },
            textTransform: "none", ...typo.label, color: following ? "primary.main" : "text.primary",
          }}
        >
          {following ? <BookmarkIcon /> : <BookmarkBorderIcon />}
          <Box component="span" sx={{ display: { xs: "none", md: "inline" } }}>{label}</Box>
        </Button>
      </span>
    </Tooltip>
  );
}

/** Follow for someone who is signed in, as one control (the hook and the button together). */
export function FollowToggle({ eventId, onToast }: { eventId: string; onToast: (message: string) => void }) {
  const follow = useFollow(eventId, true, onToast);
  return <FollowButton follow={follow} />;
}
