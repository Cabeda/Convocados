import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { KnowPlayerCard } from "~/components/KnowPlayerCard";

const apiRequest = vi.fn();
vi.mock("~/lib/api/client", () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  ApiError: class ApiError extends Error {
    status = 403;
  },
  apiErrorMessage: () => "Error",
}));

beforeEach(() => {
  apiRequest.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("KnowPlayerCard", () => {
  it("asks who's stronger and advances to the server's next pair", async () => {
    apiRequest
      .mockResolvedValueOnce({
        done: false,
        candidateName: "Jay",
        anchorName: "Carol",
        informativeVotes: 1,
        votesNeeded: 5,
      })
      .mockResolvedValueOnce({
        ok: true,
        next: {
          done: false,
          candidateName: "Jay",
          anchorName: "Dave",
          informativeVotes: 2,
          votesNeeded: 5,
        },
      });

    renderWithTheme(<KnowPlayerCard eventId="e1" />);

    const candidateButton = await screen.findByTestId("know-player-candidate");
    expect(candidateButton).toHaveTextContent("Jay");
    expect(screen.getByTestId("know-player-anchor")).toHaveTextContent("Carol");
    expect(screen.getByTestId("know-player-card")).toHaveTextContent("Jay");

    fireEvent.click(candidateButton);

    await waitFor(() =>
      expect(screen.getByTestId("know-player-anchor")).toHaveTextContent("Dave"),
    );
    expect(apiRequest).toHaveBeenCalledWith("POST /api/events/{id}/know-player", {
      params: { id: "e1" },
      body: { candidateName: "Jay", anchorName: "Carol", choice: "candidate" },
    });
  });

  it("sends a skip for 'don't know' and never renders when nothing is pending", async () => {
    apiRequest
      .mockResolvedValueOnce({
        done: false,
        candidateName: "Jay",
        anchorName: "Carol",
        informativeVotes: 0,
        votesNeeded: 5,
      })
      .mockResolvedValueOnce({ ok: true, next: { done: true } });

    renderWithTheme(<KnowPlayerCard eventId="e1" />);
    fireEvent.click(await screen.findByTestId("know-player-skip"));

    expect(apiRequest).toHaveBeenLastCalledWith("POST /api/events/{id}/know-player", {
      params: { id: "e1" },
      body: { candidateName: "Jay", anchorName: "Carol", choice: "skip" },
    });
    // Done straight after a skip stays silent on the inline card (it only
    // celebrates when the last informative answer lands).
    await waitFor(() =>
      expect(screen.queryByTestId("know-player-card")).not.toBeInTheDocument(),
    );
  });

  it("renders the all-done empty state only when asked (dialog variant)", async () => {
    apiRequest.mockResolvedValueOnce({ done: true });

    renderWithTheme(<KnowPlayerCard eventId="e1" showEmptyState />);
    expect(await screen.findByTestId("know-player-all-done")).toBeInTheDocument();
  });
});
