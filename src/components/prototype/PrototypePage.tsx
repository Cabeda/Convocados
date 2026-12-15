import "@fontsource/barlow-condensed/latin-600.css";
import "@fontsource/barlow-condensed/latin-700.css";
import React, { useRef, useState } from "react";
import {
  Avatar, Box, Button, ButtonBase, Chip, Container, Dialog, DialogActions, DialogContent,
  DialogTitle, Divider, IconButton, Paper, Stack, TextField, Tooltip, Typography, alpha, useTheme,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import AccessTimeIcon from "@mui/icons-material/AccessTime";
import Brightness4Icon from "@mui/icons-material/Brightness4";
import Brightness7Icon from "@mui/icons-material/Brightness7";
import CheckIcon from "@mui/icons-material/Check";
import CloseIcon from "@mui/icons-material/Close";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import LocationOnIcon from "@mui/icons-material/LocationOn";
import PeopleIcon from "@mui/icons-material/People";
import PaymentsIcon from "@mui/icons-material/Payments";
import ShareIcon from "@mui/icons-material/Share";
import { ThemeModeProvider, useThemeMode } from "~/components/ThemeModeProvider";
import { matchDay } from "~/theme/tokens";
import { formatMoneyCompact } from "~/lib/money";
import { NUMERAL_FONT, display, typo } from "~/components/event/story/typeScale";

type Scene = "invite" | "home" | "match" | "money";
type InviteState = "open" | "in" | "out";
type StampTone = "green" | "amber" | "clay" | "neutral";

interface Group {
  id: string;
  name: string;
  sport: string;
  slot: string;
  venue: string;
  day: string;
  dateLabel: string;
  time: string;
  joined: number;
  maxPlayers: number;
  status: "in" | "draft";
  faces: string[];
  record: string;
  balance: string;
  inviteUrl: string;
  templateKey?: string;
}

interface Charge {
  id: string;
  kind: "owe" | "owed";
  name: string;
  amount: number;
  group: string;
  note: string;
  handleLabel: string;
  handleValue: string;
  settled: boolean;
}

interface SheetTemplate {
  templateKey: string;
  name: string;
  sport: string;
  slot: string;
  venue: string;
  players: string;
  cost: string;
  day: string;
  dateLabel: string;
  time: string;
}

interface CreatorState {
  template: SheetTemplate;
  source: "home" | "match";
}

const SCENES: { id: Scene; label: string; shortLabel: string; title: string; subtitle: string }[] = [
  {
    id: "invite",
    label: "1 · First contact",
    shortLabel: "Invite",
    title: "A link from Miguel should feel like a place you belong.",
    subtitle: "The first ten seconds decide whether Sofia is curious or suspicious. Show the game, the people and the one next step.",
  },
  {
    id: "home",
    label: "2 · Your week",
    shortLabel: "Your week",
    title: "One crew today. Room for every other crew in your week.",
    subtitle: "Home is Sofia's shelf of groups, not a list of events. The next group starts from a pre-filled sheet, not a blank form.",
  },
  {
    id: "match",
    label: "3 · After the match",
    shortLabel: "Match day",
    title: "The moment after the final whistle starts the next group.",
    subtitle: "Pride is the peak moment. Turn the result into something worth sharing, and make the other group a single tap away.",
  },
  {
    id: "money",
    label: "4 · Settle up",
    shortLabel: "Money",
    title: "No pots, no Game Units. Just who owes whom.",
    subtitle: "Plain words and a way to pay settle faster than a ledger. Advanced accounting stays out of the everyday view.",
  },
];

const INVITE_FACES = ["Marta", "João", "Sam", "Alex", "Rui", "Inês", "Tomás"];

const FIRST_GROUP: Group = {
  id: "tuesday-5s",
  name: "Tuesday 5-a-side",
  sport: "Football 5v5",
  slot: "Tue · 19:30",
  venue: "Riverside pitch",
  day: "TUE",
  dateLabel: "16 DEC",
  time: "19:30",
  joined: 7,
  maxPlayers: 10,
  status: "in",
  faces: INVITE_FACES,
  record: "W2 · D1",
  balance: `You owe ${money(5)}`,
  inviteUrl: inviteUrlFor("Tuesday 5-a-side"),
  templateKey: "tuesday-5s",
};

const THURSDAY_TEMPLATE: SheetTemplate = {
  templateKey: "thursday-padel",
  name: "Thursday Padel",
  sport: "Padel",
  slot: "Thu · 20:00",
  venue: "Clube Norte",
  players: "4",
  cost: "6",
  day: "THU",
  dateLabel: "18 DEC",
  time: "20:00",
};

const SUNDAY_TEMPLATE: SheetTemplate = {
  templateKey: "sunday-football",
  name: "Sunday Football",
  sport: "Football 7v7",
  slot: "Sun · 11:00",
  venue: "Parque da Paz",
  players: "14",
  cost: "4",
  day: "SUN",
  dateLabel: "21 DEC",
  time: "11:00",
};

const FIRST_CHARGES: Charge[] = [
  {
    id: "marta-tuesday",
    kind: "owe",
    name: "Marta Silva",
    amount: 5,
    group: "Tuesday 5-a-side",
    note: "Pitch split · Tue 16 Dec",
    handleLabel: "MB WAY",
    handleValue: "912 345 678",
    settled: false,
  },
  {
    id: "joao-tuesday",
    kind: "owed",
    name: "João Costa",
    amount: 5,
    group: "Tuesday 5-a-side",
    note: "Pitch split · Tue 9 Dec",
    handleLabel: "MB WAY",
    handleValue: "911 111 111",
    settled: false,
  },
];

const AVATAR_COLORS = ["#1b6b4a", "#2f5f8a", "#9a4d2e", "#7d5700", "#5b4b8a", "#236b70"];

function money(amount: number): string {
  return formatMoneyCompact(amount, "EUR", "en");
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
}

function avatarColor(name: string): string {
  const total = [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  return AVATAR_COLORS[total % AVATAR_COLORS.length];
}

function slugify(value: string): string {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "new-group";
}

function inviteUrlFor(name: string): string {
  return `https://convocados.app/invite/${slugify(name)}`;
}

const MATCH_SUMMARY = "Reds 3–1 Blues · Tuesday 5-a-side · Player of the match: Marta Silva · https://convocados.app/events/tuesday-5s";

async function copyText(value: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

function groupFromTemplate(template: SheetTemplate, index: number): Group {
  const parsedPlayers = Number.parseInt(template.players, 10);
  return {
    id: `sheet-${index}-${slugify(template.name)}`,
    name: template.name.trim() || "New group",
    sport: template.sport.trim() || "Football",
    slot: template.slot.trim() || "This week",
    venue: template.venue.trim() || "To be confirmed",
    day: template.day,
    dateLabel: template.dateLabel,
    time: template.time,
    joined: 1,
    maxPlayers: Number.isFinite(parsedPlayers) && parsedPlayers > 1 ? parsedPlayers : 10,
    status: "draft",
    faces: ["Sofia"],
    record: "New sheet",
    balance: template.cost ? `${money(Number.parseFloat(template.cost) || 0)} each` : "",
    inviteUrl: inviteUrlFor(template.name),
    templateKey: template.templateKey,
  };
}

function Stamp({ children, tone = "neutral" }: { children: React.ReactNode; tone?: StampTone }) {
  const theme = useTheme();
  const palette = {
    green: theme.palette.primary.main,
    amber: theme.palette.attention.ring,
    clay: theme.palette.error.main,
    neutral: theme.palette.text.secondary,
  }[tone];
  return (
    <Box
      component="span"
      sx={{
        display: "inline-flex", alignItems: "center", gap: 0.5,
        border: "1.5px solid", borderColor: palette, color: palette,
        borderRadius: 1.25, px: 1, py: 0.25,
        fontWeight: 700, fontSize: "0.75rem", lineHeight: 1.5, whiteSpace: "nowrap",
        bgcolor: alpha(palette, tone === "green" && theme.palette.mode === "dark" ? 0.16 : 0.06),
      }}
    >
      {children}
    </Box>
  );
}

function Sheet({ children, sx, ...rest }: { children: React.ReactNode; sx?: object; "aria-label"?: string; "data-testid"?: string }) {
  return (
    <Paper
      elevation={0}
      variant="outlined"
      {...rest}
      sx={{
        borderColor: "divider",
        borderRadius: `${matchDay.card.radius}px`,
        bgcolor: "background.paper",
        overflow: "hidden",
        ...sx,
      }}
    >
      {children}
    </Paper>
  );
}

function AvatarStack({ names, max = 4, label }: { names: string[]; max?: number; label?: string }) {
  const visible = names.slice(0, max);
  const extra = names.length - visible.length;
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
      <Box sx={{ display: "flex", alignItems: "center" }} aria-hidden>
        {visible.map((name, index) => (
          <Avatar
            key={name}
            sx={{
              width: 28, height: 28, fontSize: "0.72rem", fontWeight: 700,
              bgcolor: avatarColor(name), color: "#fff",
              border: "2px solid", borderColor: "background.paper",
              ml: index === 0 ? 0 : -0.8,
            }}
          >
            {initials(name)}
          </Avatar>
        ))}
        {extra > 0 && (
          <Avatar sx={{ width: 28, height: 28, fontSize: "0.68rem", fontWeight: 700, bgcolor: "action.hover", color: "text.secondary", border: "2px solid", borderColor: "background.paper", ml: -0.8 }}>
            +{extra}
          </Avatar>
        )}
      </Box>
      {label && <Typography variant="caption" color="text.secondary" sx={{ minWidth: 0 }}>{label}</Typography>}
    </Box>
  );
}

function SectionHeading({ title, caption }: { title: string; caption?: string }) {
  return (
    <Box sx={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 1.5, flexWrap: "wrap" }}>
      <Typography component="h2" sx={typo.section}>{title}</Typography>
      {caption && <Typography variant="caption" color="text.secondary">{caption}</Typography>}
    </Box>
  );
}

function MetaLine({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, color: "text.secondary", "& svg": { fontSize: 18, flexShrink: 0 } }}>
      {icon}
      <Typography sx={typo.fine} color="text.secondary">{children}</Typography>
    </Box>
  );
}

function PrototypeNote({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box component="aside" sx={{ border: 1, borderColor: "divider", borderStyle: "dashed", borderRadius: `${matchDay.card.radius}px`, p: 2.25, bgcolor: alpha("#1b6b4a", 0.04) }}>
      <Typography component="h2" sx={{ ...typo.label, mb: 1 }}>{title}</Typography>
      <Box component="ul" sx={{ m: 0, pl: 2.25, display: "grid", gap: 0.75 }}>
        {children}
      </Box>
    </Box>
  );
}

function NoteItem({ children }: { children: React.ReactNode }) {
  return <Box component="li" sx={{ ...typo.fine, color: "text.secondary" }}>{children}</Box>;
}

function InviteScene({ status, onChangeStatus, onContinue }: { status: InviteState; onChangeStatus: (next: InviteState) => void; onContinue: () => void }) {
  const theme = useTheme();
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1.55fr) minmax(280px, 1fr)" }, gap: 3, alignItems: "start" }}>
      <Box sx={{ display: "grid", gap: 2.5 }}>
        <Sheet>
          <Box sx={{ p: { xs: 2.25, sm: 3 }, display: "grid", gap: 2.25 }}>
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 2 }}>
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="caption" color="text.secondary">Miguel invited you</Typography>
                <Typography component="h2" sx={{ ...typo.title, mt: 0.25 }}>Tuesday 5-a-side</Typography>
                <Typography sx={{ ...typo.body, color: "text.secondary" }}>Football 5v5 · every Tuesday</Typography>
              </Box>
              <Box sx={{ flex: "none", textAlign: "center", border: 1, borderColor: "divider", borderRadius: 2, px: 1.5, py: 1, minWidth: 64 }}>
                <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>TUE</Typography>
                <Typography sx={{ ...display.md, lineHeight: 1 }}>16</Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>DEC</Typography>
              </Box>
            </Box>
            <Box sx={{ borderTop: 1, borderColor: "divider", pt: 2, display: "grid", gap: 1 }}>
              <MetaLine icon={<AccessTimeIcon />}>19:30 – 21:00 · 90 minutes</MetaLine>
              <MetaLine icon={<LocationOnIcon />}>Riverside pitch · 5 minutes from the metro</MetaLine>
              <MetaLine icon={<PeopleIcon />}>7 in · 3 spots left · Reds vs Blues drawn when full</MetaLine>
            </Box>
            <Box sx={{ display: "grid", gap: 0.75 }}>
              <AvatarStack names={["Marta", "João", "Sam", "Alex", "Rui", "Inês", "Tomás"]} max={5} />
              <Typography sx={typo.fine} color="text.secondary">Marta, João, Sam and 4 more are already in.</Typography>
            </Box>
            <Box sx={{ borderRadius: 2, p: 2, bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === "dark" ? 0.16 : 0.07), display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1.5, flexWrap: "wrap" }}>
              <Box sx={{ minWidth: 210, flex: 1 }}>
                <Typography sx={typo.label}>No account needed.</Typography>
                <Typography sx={typo.fine} color="text.secondary">Just say you&apos;re in. Save your spot later if you want the reminders.</Typography>
              </Box>
              {status === "open" && (
                <Stack direction={{ xs: "column", sm: "row" }} spacing={1} sx={{ width: { xs: "100%", sm: "auto" } }}>
                  <Button variant="contained" size="large" onClick={() => onChangeStatus("in")}>I&apos;m in</Button>
                  <Button onClick={() => onChangeStatus("out")}>Can&apos;t make it</Button>
                </Stack>
              )}
            </Box>
            {status === "in" && (
              <Box role="status" sx={{ borderTop: 1, borderColor: "divider", pt: 2, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1.5, flexWrap: "wrap" }}>
                <Box sx={{ display: "grid", gap: 0.5 }}>
                  <Box><Stamp tone="green">You&apos;re in</Stamp></Box>
                  <Typography sx={typo.fine} color="text.secondary">Your name is on the sheet. We&apos;ll nudge you the morning of the game.</Typography>
                </Box>
                <Stack direction={{ xs: "column", sm: "row" }} spacing={1} sx={{ width: { xs: "100%", sm: "auto" } }}>
                  <Button variant="contained" endIcon={<ArrowForwardIcon />} onClick={onContinue}>Continue to your week</Button>
                  <Button onClick={() => onChangeStatus("out")}>Can&apos;t make it after all</Button>
                </Stack>
              </Box>
            )}
            {status === "out" && (
              <Box role="status" sx={{ borderTop: 1, borderColor: "divider", pt: 2, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1.5, flexWrap: "wrap" }}>
                <Box sx={{ display: "grid", gap: 0.5 }}>
                  <Box><Stamp tone="neutral">Not this week</Stamp></Box>
                  <Typography sx={typo.fine} color="text.secondary">Miguel will know you can&apos;t make it. Changed your mind?</Typography>
                </Box>
                <Button variant="outlined" onClick={() => onChangeStatus("open")}>Actually, count me in</Button>
              </Box>
            )}
          </Box>
        </Sheet>
      </Box>
      <PrototypeNote title="What to try">
        <NoteItem>Press <strong>I&apos;m in</strong> and notice there is no signup wall before the yes.</NoteItem>
        <NoteItem>The card leads with the people and the next step, not a form.</NoteItem>
        <NoteItem>Continue straight into Sofia&apos;s week to see where the multi-group story starts.</NoteItem>
      </PrototypeNote>
    </Box>
  );
}

function GroupSheet({ group, selected, onOpen }: { group: Group; selected: boolean; onOpen: () => void }) {
  const statusLabel = group.status === "in" ? "You're in" : "Draft sheet";
  const statusTone: StampTone = group.status === "in" ? "green" : "amber";
  return (
    <Sheet sx={{ borderColor: selected ? "primary.main" : "divider", borderWidth: selected ? 1.5 : 1, display: "flex", flexDirection: "column" }}>
      <Box sx={{ p: 2.25, display: "grid", gap: 1.5, flex: 1 }}>
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 1 }}>
          <Typography variant="caption" color="text.secondary">{group.sport} · {group.slot}</Typography>
          <Stamp tone={statusTone}>{statusLabel}</Stamp>
        </Box>
        <Box sx={{ display: "flex", gap: 1.5, alignItems: "flex-start" }}>
          <Box sx={{ flex: "none", textAlign: "center", border: 1, borderColor: "divider", borderRadius: 1.5, px: 0.9, py: 0.75, minWidth: 48 }}>
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", fontSize: "0.68rem" }}>{group.day}</Typography>
            <Typography sx={{ fontFamily: NUMERAL_FONT, fontWeight: 700, fontSize: "1.5rem", lineHeight: 1 }}>{group.dateLabel.split(" ")[0]}</Typography>
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography component="h3" sx={{ ...typo.lead, lineHeight: 1.2 }}>{group.name}</Typography>
            <Typography sx={typo.fine} color="text.secondary">{group.venue} · {group.time}</Typography>
          </Box>
        </Box>
        <Box sx={{ display: "grid", gap: 0.75 }}>
          <AvatarStack names={group.faces} max={4} label={`${group.joined} of ${group.maxPlayers} in`} />
          <Typography variant="caption" color="text.secondary">{group.record}{group.balance ? ` · ${group.balance}` : ""}</Typography>
        </Box>
        <Box sx={{ mt: "auto", pt: 1, borderTop: 1, borderColor: "divider", display: "flex", justifyContent: "flex-end" }}>
          <Button size="small" variant={selected ? "contained" : "outlined"} onClick={onOpen}>{selected ? "Sheet open" : "Open sheet"}</Button>
        </Box>
      </Box>
    </Sheet>
  );
}

function GhostGroupCard({ template, onClick }: { template: SheetTemplate; onClick: () => void }) {
  return (
    <ButtonBase
      onClick={onClick}
      disableRipple
      sx={{
        display: "block", textAlign: "left", width: "100%", height: "100%", minHeight: 190,
        border: "1.5px dashed", borderColor: "divider", borderRadius: `${matchDay.card.radius}px`,
        p: 2.25, transition: "border-color 140ms ease, background-color 140ms ease",
        "&:hover": { borderColor: "primary.main", bgcolor: "action.hover" },
        "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
      }}
    >
      <Box sx={{ display: "flex", flexDirection: "column", justifyContent: "space-between", height: "100%", gap: 2 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Box sx={{ width: 32, height: 32, borderRadius: "50%", border: 1, borderColor: "divider", display: "grid", placeItems: "center" }}>
            <AddIcon fontSize="small" />
          </Box>
          <Typography sx={typo.lead}>Another group</Typography>
        </Box>
        <Box>
          <Typography sx={{ ...typo.fine, color: "text.secondary" }}>
            {template.name} with other friends? Start their sheet in 30 seconds — we&apos;ll pre-fill the useful bits.
          </Typography>
        </Box>
        <Typography sx={{ ...typo.label, color: "primary.main" }}>Start their sheet →</Typography>
      </Box>
    </ButtonBase>
  );
}

function TeamColumns({ group }: { group: Group }) {
  if (group.status === "draft") {
    return (
      <Box sx={{ display: "grid", gap: 1 }}>
        <Typography sx={typo.fine} color="text.secondary">No teams yet. Share the link — teams are drawn when the crew is in.</Typography>
        <AvatarStack names={group.faces} max={4} label="Sofia is first on the sheet" />
      </Box>
    );
  }
  const split = Math.ceil(group.faces.length / 2);
  const reds = group.faces.slice(0, split);
  const blues = group.faces.slice(split);
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 2 }}>
      <Box>
        <Typography sx={{ ...typo.fine, fontWeight: 700, color: "error.main", mb: 0.75 }}>Reds · You&apos;re here</Typography>
        <Stack spacing={0.5}>
          {reds.map((name) => (
            <Box key={name} sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <Avatar sx={{ width: 22, height: 22, fontSize: "0.62rem", bgcolor: avatarColor(name), color: "#fff" }}>{initials(name)}</Avatar>
              <Typography sx={typo.fine}>{name}</Typography>
            </Box>
          ))}
        </Stack>
      </Box>
      <Box>
        <Typography sx={{ ...typo.fine, fontWeight: 700, color: "info.main", mb: 0.75 }}>Blues</Typography>
        <Stack spacing={0.5}>
          {blues.map((name) => (
            <Box key={name} sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <Avatar sx={{ width: 22, height: 22, fontSize: "0.62rem", bgcolor: avatarColor(name), color: "#fff" }}>{initials(name)}</Avatar>
              <Typography sx={typo.fine}>{name}</Typography>
            </Box>
          ))}
        </Stack>
      </Box>
    </Box>
  );
}

function HomeScene({
  groups, selectedId, charges, onSelect, onOpenCreator, onCopyInvite, onOpenMoney, onOpenMatch,
}: {
  groups: Group[];
  selectedId: string;
  charges: Charge[];
  onSelect: (id: string) => void;
  onOpenCreator: (template: SheetTemplate) => void;
  onCopyInvite: (group: Group) => void;
  onOpenMoney: () => void;
  onOpenMatch: () => void;
}) {
  const selected = groups.find((group) => group.id === selectedId) ?? groups[0];
  const hasThursday = groups.some((group) => group.templateKey === THURSDAY_TEMPLATE.templateKey);
  const nextTemplate = hasThursday ? SUNDAY_TEMPLATE : THURSDAY_TEMPLATE;
  const pendingCharge = charges.filter((charge) => !charge.settled);
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1.55fr) minmax(280px, 1fr)" }, gap: 3, alignItems: "start" }}>
      <Box sx={{ display: "grid", gap: 3 }}>
        <Box sx={{ display: "grid", gap: 1 }}>
          <SectionHeading title="Your groups" caption={`${groups.length} ${groups.length === 1 ? "sheet" : "sheets"} on your shelf`} />
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "repeat(2, minmax(0, 1fr))" }, gap: 2 }}>
            {groups.map((group) => (
              <GroupSheet key={group.id} group={group} selected={selected.id === group.id} onOpen={() => onSelect(group.id)} />
            ))}
            <GhostGroupCard template={nextTemplate} onClick={() => onOpenCreator(nextTemplate)} />
          </Box>
        </Box>
        <Sheet data-testid="selected-sheet">
          <Box sx={{ p: { xs: 2.25, sm: 2.75 }, display: "grid", gap: 2 }}>
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 1.5, flexWrap: "wrap" }}>
              <Box>
                <Typography variant="caption" color="text.secondary">{selected.sport} · {selected.slot}</Typography>
                <Typography component="h3" sx={typo.lead}>{selected.name}</Typography>
                <Typography sx={typo.fine} color="text.secondary">{selected.venue} · {selected.time}</Typography>
              </Box>
              <Button variant="outlined" size="small" startIcon={<ContentCopyIcon />} onClick={() => onCopyInvite(selected)}>Copy invite link</Button>
            </Box>
            <Divider />
            <TeamColumns group={selected} />
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
              {selected.status === "in" && <Button size="small" onClick={onOpenMatch}>See last match recap</Button>}
              <Button size="small" onClick={onOpenMoney} startIcon={<PaymentsIcon />}>Open money view</Button>
            </Box>
          </Box>
        </Sheet>
        <Box sx={{ display: "grid", gap: 1.25 }}>
          <SectionHeading title="This week" caption="One timeline for every crew" />
          <Sheet>
            <Box>
              {groups.map((group, index) => (
                <Box key={group.id}>
                  {index > 0 && <Divider />}
                  <Box sx={{ p: 2, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1.5, flexWrap: "wrap" }}>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minWidth: 0 }}>
                      <Typography sx={{ ...display.sm, minWidth: 54 }}>{group.day} {group.time}</Typography>
                      <Box sx={{ minWidth: 0 }}>
                        <Typography sx={{ ...typo.label }}>{group.name}</Typography>
                        <Typography sx={typo.fine} color="text.secondary">
                          {group.status === "in" ? `${group.venue} · You're in` : `${group.venue} · Draft · invite your crew`}
                        </Typography>
                      </Box>
                    </Box>
                    {group.status === "draft" ? (
                      <Button size="small" variant="contained" onClick={() => onCopyInvite(group)}>Copy invite link</Button>
                    ) : (
                      <Stamp tone="green">You&apos;re in</Stamp>
                    )}
                  </Box>
                </Box>
              ))}
              <Divider />
              <Box sx={{ p: 2, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1.5, flexWrap: "wrap" }}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
                  <PaymentsIcon color="action" />
                  <Box>
                    <Typography sx={{ ...typo.label }}>{pendingCharge.length === 0 ? "All square with your crews" : "Money needs a quick look"}</Typography>
                    <Typography sx={typo.fine} color="text.secondary">
                      {pendingCharge.length === 0 ? "Every split is marked paid." : `${pendingCharge.length} open ${pendingCharge.length === 1 ? "split" : "splits"} across your sheets`}
                    </Typography>
                  </Box>
                </Box>
                <Button size="small" onClick={onOpenMoney}>Settle up</Button>
              </Box>
            </Box>
          </Sheet>
        </Box>
      </Box>
      <PrototypeNote title="What to try">
        <NoteItem>Sofia starts with one group. Press <strong>Start their sheet</strong> on the dashed card and keep the pre-filled Thursday Padel details.</NoteItem>
        <NoteItem>After creating it, Thursday Padel joins the shelf and the week timeline.</NoteItem>
        <NoteItem>Open a group sheet to see faces and teams, then jump to money or match day from the sheet.</NoteItem>
      </PrototypeNote>
    </Box>
  );
}

function MatchPoster() {
  const theme = useTheme();
  return (
    <Box
      sx={{
        maxWidth: 340, mx: "auto", p: 2.5, border: "1.5px solid", borderColor: "primary.main",
        borderRadius: 2.5, bgcolor: theme.palette.mode === "light" ? "#f8faf6" : "#1a1d1b",
        color: "text.primary", display: "grid", gap: 1.5,
      }}
    >
      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 1 }}>
        <Typography sx={{ ...typo.label, color: "primary.main" }}>Convocados</Typography>
        <Typography variant="caption" color="text.secondary">Final · Tue 16 Dec</Typography>
      </Box>
      <Typography sx={{ ...typo.section, color: "text.secondary" }}>Tuesday 5-a-side · Riverside</Typography>
      <Box sx={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", gap: 1, py: 1 }}>
        <Box sx={{ textAlign: "center" }}>
          <Typography sx={{ ...typo.fine, fontWeight: 700, color: "error.main" }}>Reds</Typography>
          <Typography sx={{ ...display.lg, lineHeight: 1, color: "error.main" }}>3</Typography>
        </Box>
        <Typography sx={{ ...display.md, color: "text.secondary" }}>–</Typography>
        <Box sx={{ textAlign: "center" }}>
          <Typography sx={{ ...typo.fine, fontWeight: 700, color: "info.main" }}>Blues</Typography>
          <Typography sx={{ ...display.lg, lineHeight: 1, color: "info.main" }}>1</Typography>
        </Box>
      </Box>
      <Divider />
      <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1, flexWrap: "wrap" }}>
        <Typography sx={typo.fine}>Player of the match · Marta Silva</Typography>
        <Typography sx={typo.fine}>You won · +3 this season</Typography>
      </Box>
      <Typography sx={typo.fine} color="text.secondary">Think your other crew could beat this? Start their sheet.</Typography>
    </Box>
  );
}

function MatchScene({
  groups, onOpenCreator, onOpenHome,
}: {
  groups: Group[];
  onOpenCreator: (template: SheetTemplate) => void;
  onOpenHome: () => void;
}) {
  const [shareOpen, setShareOpen] = useState(false);
  const [summaryCopy, setSummaryCopy] = useState<"idle" | "copied" | "failed">("idle");
  const hasThursday = groups.some((group) => group.templateKey === THURSDAY_TEMPLATE.templateKey);
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1.55fr) minmax(280px, 1fr)" }, gap: 3, alignItems: "start" }}>
      <Box sx={{ display: "grid", gap: 2.5 }}>
        <Sheet>
          <Box sx={{ p: { xs: 2.25, sm: 3 }, display: "grid", gap: 2 }}>
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 1.5 }}>
              <Box>
                <Typography variant="caption" color="text.secondary">Tuesday 5-a-side · Match 6</Typography>
                <Typography component="h2" sx={{ ...typo.title, mt: 0.25 }}>Reds 3 – 1 Blues</Typography>
              </Box>
              <Stamp tone="green">You won</Stamp>
            </Box>
            <Box sx={{ borderTop: 1, borderColor: "divider", pt: 2, display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 2 }}>
              <Box>
                <Typography sx={{ ...typo.fine, fontWeight: 700, color: "error.main" }}>Reds</Typography>
                <Typography sx={typo.fine} color="text.secondary">Marta · João · Sofia · Inês</Typography>
              </Box>
              <Box>
                <Typography sx={{ ...typo.fine, fontWeight: 700, color: "info.main" }}>Blues</Typography>
                <Typography sx={typo.fine} color="text.secondary">Alex · Rui · Sam · Tomás</Typography>
              </Box>
            </Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, flexWrap: "wrap", borderTop: 1, borderColor: "divider", pt: 2 }}>
              <Avatar sx={{ width: 32, height: 32, bgcolor: avatarColor("Marta Silva"), color: "#fff" }}>MS</Avatar>
              <Box sx={{ flex: 1, minWidth: 170 }}>
                <Typography sx={typo.label}>Marta Silva · player of the match</Typography>
                <Typography sx={typo.fine} color="text.secondary">2 goals · +3 points this season</Typography>
              </Box>
              <Button variant="contained" startIcon={<ShareIcon />} onClick={() => { setSummaryCopy("idle"); setShareOpen(true); }}>Share match card</Button>
            </Box>
          </Box>
        </Sheet>
        <Sheet sx={{ borderColor: "primary.main" }}>
          <Box sx={{ p: { xs: 2.25, sm: 2.75 }, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 2, flexWrap: "wrap" }}>
            <Box sx={{ maxWidth: 520 }}>
              <Typography variant="caption" color="primary.main" sx={{ fontWeight: 700 }}>The next group moment</Typography>
              <Typography component="h2" sx={{ ...typo.lead, mt: 0.25 }}>
                {hasThursday ? "Thursday Padel is already on your week." : "Thursday padel with work friends?"}
              </Typography>
              <Typography sx={typo.fine} color="text.secondary">
                {hasThursday ? "Same fair teams, same easy settle. Invite the rest of the crew when you're ready." : "Same quick setup, fair teams and easy settle. Start their sheet in 30 seconds — we've pre-filled what we know."}
              </Typography>
            </Box>
            {hasThursday ? (
              <Button variant="contained" endIcon={<ArrowForwardIcon />} onClick={onOpenHome}>Back to your week</Button>
            ) : (
              <Button variant="contained" onClick={() => onOpenCreator(THURSDAY_TEMPLATE)}>Start Thursday padel&apos;s sheet</Button>
            )}
          </Box>
        </Sheet>
      </Box>
      <PrototypeNote title="What to try">
        <NoteItem>Press <strong>Share match card</strong> to preview the result as a card made for the group chat.</NoteItem>
        <NoteItem>Copy the card summary or open WhatsApp share from the dialog.</NoteItem>
        <NoteItem>Press <strong>Start Thursday padel&apos;s sheet</strong> at the peak moment to see the same pre-filled flow from Home.</NoteItem>
      </PrototypeNote>
      <Dialog open={shareOpen} onClose={() => setShareOpen(false)} maxWidth="xs" fullWidth aria-labelledby="match-card-title">
        <DialogTitle id="match-card-title" sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
          <span>Match card</span>
          <IconButton aria-label="Close match card" onClick={() => setShareOpen(false)}><CloseIcon /></IconButton>
        </DialogTitle>
        <DialogContent sx={{ pb: 1 }}>
          <MatchPoster />
          {summaryCopy === "copied" && <Typography role="status" sx={{ ...typo.fine, color: "primary.main", textAlign: "center", mt: 1.5 }}>Card summary copied.</Typography>}
          {summaryCopy === "failed" && (
            <Typography role="status" sx={{ ...typo.fine, color: "error.main", mt: 1.5, textAlign: "center", overflowWrap: "anywhere" }}>
              Clipboard blocked — copy this summary manually: {MATCH_SUMMARY}
            </Typography>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5, flexWrap: "wrap", gap: 1 }}>
          <Button
            variant="contained"
            startIcon={<ContentCopyIcon />}
            onClick={() => { void copyText(MATCH_SUMMARY).then((ok) => setSummaryCopy(ok ? "copied" : "failed")); }}
          >
            Copy summary
          </Button>
          <Button
            component="a"
            target="_blank"
            rel="noopener noreferrer"
            href={`https://wa.me/?text=${encodeURIComponent("Reds 3–1 Blues · Tuesday 5-a-side · Player of the match: Marta Silva. Next: https://convocados.app/events/tuesday-5s")}`}
            startIcon={<ShareIcon />}
          >
            Share to WhatsApp
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

function MoneyScene({
  charges, onToggleSettled, onCopyHandle,
}: {
  charges: Charge[];
  onToggleSettled: (id: string) => void;
  onCopyHandle: (charge: Charge) => void;
}) {
  const pendingOwe = charges.filter((charge) => !charge.settled && charge.kind === "owe").reduce((sum, charge) => sum + charge.amount, 0);
  const pendingOwed = charges.filter((charge) => !charge.settled && charge.kind === "owed").reduce((sum, charge) => sum + charge.amount, 0);
  const allSettled = pendingOwe === 0 && pendingOwed === 0;
  const summary = allSettled
    ? "All square."
    : pendingOwe > 0 && pendingOwed > 0
      ? `${money(pendingOwed)} in · ${money(pendingOwe)} out`
      : pendingOwe > 0
        ? `${money(pendingOwe)} to pay`
        : `${money(pendingOwed)} to receive`;
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1.55fr) minmax(280px, 1fr)" }, gap: 3, alignItems: "start" }}>
      <Box sx={{ display: "grid", gap: 2.5 }}>
        <Sheet>
          <Box sx={{ p: { xs: 2.25, sm: 3 }, display: "grid", gap: 1 }}>
            <Typography variant="caption" color="text.secondary">Across your groups</Typography>
            <Typography component="h2" sx={{ ...display.md, color: allSettled ? "primary.main" : pendingOwe > 0 ? "error.main" : "primary.main" }}>{summary}</Typography>
            <Typography sx={typo.fine} color="text.secondary">
              {allSettled ? "Nothing left to chase. Your crews are square." : "No pots, no Game Units. Just who owes whom and how to settle it."}
            </Typography>
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mt: 1 }}>
              <Stamp tone="green">You&apos;re owed {money(pendingOwed)}</Stamp>
              <Stamp tone="clay">You owe {money(pendingOwe)}</Stamp>
            </Box>
          </Box>
        </Sheet>
        <Box sx={{ display: "grid", gap: 1.5 }}>
          {charges.map((charge) => {
            const accent = charge.settled ? "divider" : charge.kind === "owe" ? "error.main" : "primary.main";
            return (
              <Sheet key={charge.id} data-testid={`charge-${charge.id}`} sx={{ borderLeft: "4px solid", borderLeftColor: accent }}>
                <Box sx={{ p: 2.25, display: "grid", gap: 1.25 }}>
                  <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1.5, flexWrap: "wrap" }}>
                    <Avatar sx={{ width: 36, height: 36, bgcolor: avatarColor(charge.name), color: "#fff", fontWeight: 700 }}>{initials(charge.name)}</Avatar>
                    <Box sx={{ flex: 1, minWidth: 190 }}>
                      <Typography sx={{ ...typo.lead, fontSize: "1.05rem" }}>
                        {charge.kind === "owe" ? `You owe ${charge.name} ${money(charge.amount)}` : `${charge.name} owes you ${money(charge.amount)}`}
                      </Typography>
                      <Typography sx={typo.fine} color="text.secondary">{charge.note} · {charge.group}</Typography>
                      <Typography sx={typo.fine} color="text.secondary">
                        {charge.handleLabel} · {charge.handleValue}{charge.kind === "owed" ? " · your handle" : ""}
                      </Typography>
                    </Box>
                    <Stamp tone={charge.settled ? "green" : charge.kind === "owe" ? "clay" : "green"}>
                      {charge.settled ? "Settled" : charge.kind === "owe" ? "To pay" : "To receive"}
                    </Stamp>
                  </Box>
                  <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                    {!charge.settled ? (
                      <>
                        <Button variant="contained" size="small" startIcon={<CheckIcon />} onClick={() => onToggleSettled(charge.id)}>
                          {charge.kind === "owe" ? "Mark as paid" : "Mark as received"}
                        </Button>
                        <Button variant="outlined" size="small" startIcon={<ContentCopyIcon />} onClick={() => onCopyHandle(charge)}>
                          {charge.kind === "owe" ? `Copy ${charge.handleLabel}` : `Copy my ${charge.handleLabel}`}
                        </Button>
                      </>
                    ) : (
                      <Button variant="text" size="small" onClick={() => onToggleSettled(charge.id)}>Undo</Button>
                    )}
                  </Box>
                </Box>
              </Sheet>
            );
          })}
        </Box>
        <Box>
          <Box component="details" sx={{ border: 1, borderColor: "divider", borderRadius: `${matchDay.card.radius}px`, p: 2 }}>
            <Typography component="summary" sx={{ ...typo.label, cursor: "pointer" }}>Advanced ledger · pot, Game Units, extras</Typography>
            <Typography sx={{ ...typo.fine, color: "text.secondary", mt: 1 }}>
              Only for groups that opt into shared extras. Everyday splits never make you learn this vocabulary.
            </Typography>
          </Box>
        </Box>
      </Box>
      <PrototypeNote title="What to try">
        <NoteItem>Press <strong>Mark as paid</strong> on Marta&apos;s split and watch the summary update.</NoteItem>
        <NoteItem>Try <strong>Mark as received</strong> on João&apos;s split to reach <strong>All square.</strong></NoteItem>
        <NoteItem>Use <strong>Undo</strong> if you want to replay the state.</NoteItem>
      </PrototypeNote>
    </Box>
  );
}

function CreateGroupDialog({
  template, source, onClose, onCreate, onOpenWeek,
}: {
  template: SheetTemplate;
  source: "home" | "match";
  onClose: () => void;
  onCreate: (template: SheetTemplate) => void;
  onOpenWeek: () => void;
}) {
  const [fields, setFields] = useState<SheetTemplate>({ ...template });
  const [step, setStep] = useState<"form" | "created">("form");
  const [createdName, setCreatedName] = useState("");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const inviteUrl = inviteUrlFor(createdName || fields.name);
  const update = (key: keyof SheetTemplate, value: string) => setFields((previous) => ({ ...previous, [key]: value }));
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!fields.name.trim()) return;
    onCreate(fields);
    setCreatedName(fields.name.trim());
    setStep("created");
  };
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs" aria-labelledby="create-sheet-title">
      <form onSubmit={submit}>
        <DialogTitle id="create-sheet-title" sx={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 1 }}>
          <Box>
            {step === "form" ? (
              <>
                <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block" }}>Another group · pre-filled</Typography>
                <Typography component="span" sx={typo.lead}>Start {fields.name.trim() || template.name}&apos;s sheet</Typography>
              </>
            ) : (
              <Typography component="span" sx={typo.lead}>Sheet started.</Typography>
            )}
          </Box>
          <IconButton aria-label="Close sheet starter" onClick={onClose} size="small"><CloseIcon /></IconButton>
        </DialogTitle>
        {step === "form" ? (
          <>
            <DialogContent sx={{ display: "grid", gap: 1.5, pt: 0.5 }}>
              <Typography sx={typo.fine} color="text.secondary">
                Same setup, different crew. We pre-filled the useful bits — change anything.
              </Typography>
              <TextField label="Group name" size="small" value={fields.name} onChange={(event) => update("name", event.target.value)} autoFocus fullWidth />
              <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
                <TextField label="Sport" size="small" value={fields.sport} onChange={(event) => update("sport", event.target.value)} />
                <TextField label="Usual slot" size="small" value={fields.slot} onChange={(event) => update("slot", event.target.value)} />
              </Box>
              <TextField label="Venue" size="small" value={fields.venue} onChange={(event) => update("venue", event.target.value)} fullWidth />
              <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
                <TextField label="Players" size="small" value={fields.players} onChange={(event) => update("players", event.target.value)} />
                <TextField label="Cost each" size="small" value={fields.cost} onChange={(event) => update("cost", event.target.value)} />
              </Box>
            </DialogContent>
            <DialogActions sx={{ px: 3, pb: 2.5 }}>
              <Button onClick={onClose}>Cancel</Button>
              <Button type="submit" variant="contained" disabled={!fields.name.trim()}>Start the sheet</Button>
            </DialogActions>
          </>
        ) : (
          <>
            <DialogContent sx={{ display: "grid", gap: 1.5, pt: 0.5 }}>
              <Typography sx={typo.fine} color="text.secondary">
                Send the link to your {createdName || "new"} crew. No account needed for them to join.
              </Typography>
              <Box sx={{ border: 1, borderColor: "divider", borderRadius: 1.5, p: 1.5, bgcolor: "action.hover", wordBreak: "break-all" }}>
                <Typography sx={{ ...typo.fine, fontFamily: "monospace" }}>{inviteUrl}</Typography>
              </Box>
              {copyState === "copied" && <Typography role="status" sx={typo.fine} color="primary.main">Invite link copied.</Typography>}
              {copyState === "failed" && (
                <Typography role="status" sx={typo.fine} color="error.main">
                  Clipboard blocked — select the link above and copy it manually.
                </Typography>
              )}
            </DialogContent>
            <DialogActions sx={{ px: 3, pb: 2.5, flexWrap: "wrap", gap: 1 }}>
              <Button
                variant="outlined"
                startIcon={<ContentCopyIcon />}
                onClick={() => { void copyText(inviteUrl).then((ok) => setCopyState(ok ? "copied" : "failed")); }}
              >
                {copyState === "copied" ? "Copied" : "Copy invite link"}
              </Button>
              <Button variant="contained" onClick={onOpenWeek}>
                {source === "match" ? "See your week" : "See it on your week"}
              </Button>
            </DialogActions>
          </>
        )}
      </form>
    </Dialog>
  );
}

function PrototypeExperience() {
  const theme = useTheme();
  const { mode, toggleMode } = useThemeMode();
  const [scene, setScene] = useState<Scene>("invite");
  const [inviteStatus, setInviteStatus] = useState<InviteState>("open");
  const [groups, setGroups] = useState<Group[]>([FIRST_GROUP]);
  const [selectedGroupId, setSelectedGroupId] = useState(FIRST_GROUP.id);
  const [charges, setCharges] = useState<Charge[]>(FIRST_CHARGES);
  const [creator, setCreator] = useState<CreatorState | null>(null);
  const [notice, setNotice] = useState("");
  const noticeGenerationRef = useRef(0);

  const changeInviteStatus = (next: InviteState) => {
    setInviteStatus(next);
    setGroups((previous) => previous.map((group) => group.id === FIRST_GROUP.id
      ? {
          ...group,
          joined: next === "in" ? 8 : 7,
          faces: next === "in" ? ["Marta", "João", "Sam", "Sofia", "Alex", "Rui", "Inês", "Tomás"] : INVITE_FACES,
        }
      : group));
  };

  const reset = () => {
    noticeGenerationRef.current += 1;
    setScene("invite");
    setInviteStatus("open");
    setGroups([FIRST_GROUP]);
    setSelectedGroupId(FIRST_GROUP.id);
    setCharges(FIRST_CHARGES);
    setCreator(null);
    setNotice("");
  };

  const openCreator = (template: SheetTemplate, source: CreatorState["source"]) => {
    setNotice("");
    setCreator({ template, source });
  };

  const createGroup = (template: SheetTemplate) => {
    const newGroup = groupFromTemplate(template, groups.length);
    setGroups((previous) => [...previous, newGroup]);
    setSelectedGroupId(newGroup.id);
  };

  const copyInvite = (group: Group) => {
    const generation = ++noticeGenerationRef.current;
    void copyText(group.inviteUrl).then((ok) => {
      if (noticeGenerationRef.current !== generation) return;
      setNotice(ok ? `Invite link for ${group.name} copied` : `Clipboard blocked — copy this link manually: ${group.inviteUrl}`);
    });
  };

  const copyHandle = (charge: Charge) => {
    const generation = ++noticeGenerationRef.current;
    void copyText(charge.handleValue).then((ok) => {
      if (noticeGenerationRef.current !== generation) return;
      setNotice(ok ? `${charge.handleLabel} details copied` : `Clipboard blocked — copy this ${charge.handleLabel} number manually: ${charge.handleValue}`);
    });
  };

  const toggleSettled = (id: string) => {
    setCharges((previous) => previous.map((charge) => charge.id === id ? { ...charge, settled: !charge.settled } : charge));
  };

  const currentScene = SCENES.find((item) => item.id === scene) ?? SCENES[0];

  return (
    <Box
      sx={{
        minHeight: "100dvh", bgcolor: "background.default", color: "text.primary",
        "& :focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
      }}
    >
      <Box component="header" sx={{ borderBottom: 1, borderColor: "divider", bgcolor: "background.paper", position: "sticky", top: 0, zIndex: 10 }}>
        <Box sx={{ maxWidth: 1120, mx: "auto", px: { xs: 2, sm: 3 }, py: 1.25, display: "flex", alignItems: "center", gap: 1.25, flexWrap: "wrap" }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <Box aria-hidden sx={{ width: 28, height: 28, borderRadius: "50%", bgcolor: "primary.main", color: "primary.contrastText", display: "grid", placeItems: "center", fontFamily: NUMERAL_FONT, fontWeight: 700, fontSize: "1.15rem" }}>C</Box>
            <Typography component="span" sx={{ fontWeight: 700 }}>Convocados</Typography>
          </Box>
          <Chip label="Interactive prototype · English demo" size="small" variant="outlined" sx={{ maxWidth: "100%", display: { xs: "none", sm: "inline-flex" } }} />
          <Box sx={{ flex: 1 }} />
          <Tooltip title={mode === "light" ? "Dark theme" : "Light theme"}>
            <IconButton aria-label={mode === "light" ? "Switch to dark theme" : "Switch to light theme"} onClick={toggleMode} size="small">
              {mode === "light" ? <Brightness4Icon fontSize="small" /> : <Brightness7Icon fontSize="small" />}
            </IconButton>
          </Tooltip>
          <Button size="small" onClick={reset}>Reset demo</Button>
        </Box>
        <Box sx={{ maxWidth: 1120, mx: "auto", px: { xs: 2, sm: 3 }, pb: 1.25, display: "flex", gap: 1, overflowX: "auto" }} role="tablist" aria-label="Sofia's story scenes">
          {SCENES.map((item) => (
            <Button
              key={item.id}
              id={`story-tab-${item.id}`}
              role="tab"
              aria-selected={scene === item.id}
              aria-controls="story-panel"
              variant={scene === item.id ? "contained" : "text"}
              size="small"
              onClick={() => { noticeGenerationRef.current += 1; setScene(item.id); setNotice(""); }}
              sx={{ flexShrink: 0 }}
            >
              {item.label}
            </Button>
          ))}
        </Box>
      </Box>
      <Container maxWidth="lg" sx={{ maxWidth: "1120px !important", py: { xs: 3, md: 4 } }}>
        <Box sx={{ mb: { xs: 2.5, md: 3.5 }, display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 2, flexWrap: "wrap" }}>
          <Box sx={{ maxWidth: 720 }}>
            <Typography component="h1" sx={{ ...typo.title, fontSize: { xs: "1.7rem", sm: "2.05rem" }, textWrap: "balance" }}>{currentScene.title}</Typography>
            <Typography sx={{ ...typo.body, color: "text.secondary", mt: 0.75, maxWidth: "68ch" }}>{currentScene.subtitle}</Typography>
          </Box>
          <Typography variant="caption" color="text.secondary" sx={{ maxWidth: 230, textAlign: { md: "right" } }}>
            Sofia&apos;s week · web concept for the multi-group loop
          </Typography>
        </Box>
        {notice && (
          <Box role="status" aria-live="polite" sx={{ mb: 2, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1, border: 1, borderColor: "divider", borderRadius: 1.5, px: 1.5, py: 1, bgcolor: alpha(theme.palette.primary.main, mode === "dark" ? 0.16 : 0.07), overflowWrap: "anywhere" }}>
            <Typography sx={typo.fine}>{notice}</Typography>
            <IconButton size="small" aria-label="Dismiss notice" onClick={() => setNotice("")}><CloseIcon fontSize="small" /></IconButton>
          </Box>
        )}
        <Box id="story-panel" role="tabpanel" aria-labelledby={`story-tab-${scene}`} aria-label={currentScene.shortLabel}>
          {scene === "invite" && (
            <InviteScene
              status={inviteStatus}
              onChangeStatus={changeInviteStatus}
              onContinue={() => setScene("home")}
            />
          )}
          {scene === "home" && (
            <HomeScene
              groups={groups}
              selectedId={selectedGroupId}
              charges={charges}
              onSelect={setSelectedGroupId}
              onOpenCreator={(template) => openCreator(template, "home")}
              onCopyInvite={copyInvite}
              onOpenMoney={() => setScene("money")}
              onOpenMatch={() => setScene("match")}
            />
          )}
          {scene === "match" && (
            <MatchScene
              groups={groups}
              onOpenCreator={(template) => openCreator(template, "match")}
              onOpenHome={() => setScene("home")}
            />
          )}
          {scene === "money" && (
            <MoneyScene
              charges={charges}
              onToggleSettled={toggleSettled}
              onCopyHandle={copyHandle}
            />
          )}
        </Box>
      </Container>
      {creator && (
        <CreateGroupDialog
          key={`${creator.template.name}-${creator.source}`}
          template={creator.template}
          source={creator.source}
          onClose={() => setCreator(null)}
          onCreate={createGroup}
          onOpenWeek={() => { setCreator(null); setScene("home"); }}
        />
      )}
    </Box>
  );
}

export default function PrototypePage() {
  return (
    <ThemeModeProvider>
      <PrototypeExperience />
    </ThemeModeProvider>
  );
}
