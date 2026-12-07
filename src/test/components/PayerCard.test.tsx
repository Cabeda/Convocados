import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { PayerCard } from "~/components/PayerCard";

const apiRequest = vi.fn();
vi.mock("~/lib/api/client", () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));

const state = {
  gameId: "g1",
  mode: "tracked",
  hasCost: true,
  payerName: "Ana",
  isPayer: false,
  isRosterPlayer: true,
  canClaim: true,
  payerDetailsUrl: null,
  vacant: false,
};

beforeEach(() => {
  apiRequest.mockReset();
  apiRequest.mockImplementation((operation: string) =>
    Promise.resolve(operation.startsWith("GET ") ? state : {}),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PayerCard takeover", () => {
  it("confirms before displacing the current payer", async () => {
    renderWithTheme(<PayerCard eventId="e1" />);

    const trigger = await screen.findByRole("button", { name: "Take over from Ana" });
    fireEvent.click(trigger);

    expect(await screen.findByText("Ana is collecting. Take over?")).toBeInTheDocument();
    expect(apiRequest).not.toHaveBeenCalledWith(
      "POST /api/events/{id}/payments/payer/claim",
      expect.anything(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Take over" }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(
        "POST /api/events/{id}/payments/payer/claim",
        expect.objectContaining({ params: { id: "e1" } }),
      ),
    );
  });
});

describe("PayerCard manager picker", () => {
  const managerState = {
    ...state,
    payerName: null,
    vacant: true,
    isPayer: false,
    isRosterPlayer: false,
    canClaim: false,
    canManage: true,
    candidates: [
      { eventPlayerId: "ep1", name: "Ana" },
      { eventPlayerId: "ep2", name: "Bruno" },
    ],
  };

  it("lets an admin who is not on the roster put a player in the role", async () => {
    apiRequest.mockImplementation((operation: string) =>
      Promise.resolve(operation.startsWith("GET ") ? managerState : {}),
    );
    renderWithTheme(<PayerCard eventId="e1" />);

    fireEvent.click(await screen.findByRole("button", { name: "Choose who collects" }));
    fireEvent.mouseDown(await screen.findByRole("combobox"));
    fireEvent.click(await screen.findByRole("option", { name: "Bruno" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(
        "PATCH /api/events/{id}/payments/config",
        expect.objectContaining({
          params: { id: "e1" },
          body: expect.objectContaining({ gameId: "g1", mode: "tracked", payerEventPlayerId: "ep2" }),
        }),
      ),
    );
  });

  it("shows the failure inside the dialog and forgets the pick on cancel", async () => {
    apiRequest.mockImplementation((operation: string) =>
      operation.startsWith("GET ") ? Promise.resolve(managerState) : Promise.reject(new Error("429")),
    );
    renderWithTheme(<PayerCard eventId="e1" />);

    fireEvent.click(await screen.findByRole("button", { name: "Choose who collects" }));
    fireEvent.mouseDown(await screen.findByRole("combobox"));
    fireEvent.click(await screen.findByRole("option", { name: "Bruno" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("That didn't work. Try again.")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Choose who collects" }));
    expect(screen.queryByText("That didn't work. Try again.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("shows no picker to a player who cannot manage", async () => {
    renderWithTheme(<PayerCard eventId="e1" />);
    await screen.findByRole("button", { name: "Take over from Ana" });
    expect(screen.queryByRole("button", { name: "Choose who collects" })).not.toBeInTheDocument();
  });
});
