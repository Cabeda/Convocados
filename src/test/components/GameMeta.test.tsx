/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, afterEach } from "vitest";
import { screen, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { GameMeta } from "~/components/event/story/GameMeta";

afterEach(() => cleanup());

const WEEKLY = JSON.stringify({ freq: "weekly", interval: 1, byDay: "FR" });
const render = (o = {}) => renderWithTheme(
  <GameMeta
    eventId="evt-1" recurrenceRule={null} durationMinutes={60} maxPlayers={10} canEdit={false} canViewPrice={false}
    price={{ loaded: true, cost: null }} {...o}
  />,
);

describe("GameMeta — what stays the same from game to game, said once", () => {
  it("lists repeat, length and price as separate items, never as one dotted string", () => {
    render({ recurrenceRule: WEEKLY, canViewPrice: true, price: { loaded: true, cost: { totalAmount: 50, currency: "EUR" } } });
    const items = screen.getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual(["Weekly", "60 min", "€5 each"]);
    expect(screen.getByTestId("game-meta").textContent).not.toMatch(/·/);
  });

  it("names a longer repeat in words, and says nothing of repeating for a one-off", () => {
    render({ recurrenceRule: JSON.stringify({ freq: "weekly", interval: 2, byDay: "FR" }) });
    expect(screen.getByTestId("repeat-pill")).toHaveTextContent("Every 2 weeks");
    cleanup();
    render();
    expect(screen.queryByTestId("repeat-pill")).not.toBeInTheDocument();
    expect(screen.getByTestId("next-game-length")).toHaveTextContent("60 min");
  });

  it("shows a player their own share and an organiser the share and the total", () => {
    render({ canViewPrice: true, price: { loaded: true, cost: { totalAmount: 50, currency: "EUR" } } });
    expect(screen.getByTestId("price-pill")).toHaveTextContent("€5 each");
    expect(screen.queryByText(/total/)).not.toBeInTheDocument();
    cleanup();
    render({ canEdit: true, canViewPrice: true, maxPlayers: 16, price: { loaded: true, cost: { totalAmount: 80, currency: "EUR" } } });
    expect(screen.getByTestId("price-pill")).toHaveTextContent("€5 each");
    expect(screen.getByTestId("price-pill")).toHaveTextContent("€80 total");
  });

  it("holds the price's room, unseen and unread, until the answer is in", () => {
    render({ canViewPrice: true, price: { loaded: false, cost: null } });
    const room = screen.getByTestId("price-room");
    expect(room).toHaveAttribute("aria-hidden", "true");
    expect(room).toHaveStyle({ visibility: "hidden" });
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("offers an organiser whose game has no price a labelled way to set one, and nobody else", () => {
    render({ canEdit: true, canViewPrice: true });
    expect(screen.getByRole("link", { name: "Set price" })).toHaveAttribute("href", "/events/evt-1/payments");
    cleanup();
    render({ canEdit: false, canViewPrice: true });
    expect(screen.queryByRole("link", { name: "Set price" })).not.toBeInTheDocument();
  });

  it("lets the organiser say who collects, as soon as there is a price: the pay reminder at the end goes with that person's link", () => {
    render({ canEdit: true, canViewPrice: true, maxPlayers: 16, price: { loaded: true, cost: { totalAmount: 80, currency: "EUR" } } });
    expect(screen.getByRole("link", { name: "Who collects?" })).toHaveAttribute("href", "/events/evt-1/payments?collect=1");
    cleanup();
    // Not for a player, and not before there is anything to collect.
    render({ canEdit: false, canViewPrice: true, price: { loaded: true, cost: { totalAmount: 50, currency: "EUR" } } });
    expect(screen.queryByRole("link", { name: "Who collects?" })).not.toBeInTheDocument();
    cleanup();
    render({ canEdit: true, canViewPrice: true });
    expect(screen.queryByRole("link", { name: "Who collects?" })).not.toBeInTheDocument();
  });

  it("renders nothing at all when there is nothing to say", () => {
    render({ durationMinutes: 0 });
    expect(screen.queryByTestId("game-meta")).not.toBeInTheDocument();
  });
});
