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
        candidateImageUrl: "https://img.example/jay.png",
        anchorImageUrl: null,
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
    // The deck shows the newcomer's profile photo when they have one.
    expect(
      screen.getByTestId("know-player-swipe-card").querySelector('img[src="https://img.example/jay.png"]'),
    ).not.toBeNull();
    expect(screen.getByTestId("know-player-anchor")).toHaveTextContent("Carol");
    expect(screen.getByTestId("know-player-card")).toHaveTextContent("Jay");
    expect(screen.getByTestId("know-player-progress").children).toHaveLength(5);

    fireEvent.click(candidateButton);

    await waitFor(() =>
      expect(screen.getByTestId("know-player-anchor")).toHaveTextContent("Dave"),
    );
    expect(apiRequest).toHaveBeenCalledWith("POST /api/events/{id}/know-player", {
      params: { id: "e1" },
      body: { candidateName: "Jay", anchorName: "Carol", choice: "candidate" },
    });
  });

  it("swiping the card right picks the newcomer; a vertical drag posts nothing (it is a page scroll)", async () => {
    apiRequest
      .mockResolvedValueOnce({
        done: false,
        candidateName: "Jay",
        anchorName: "Carol",
        candidateImageUrl: null,
        anchorImageUrl: null,
        informativeVotes: 0,
        votesNeeded: 5,
      })
      .mockResolvedValueOnce({ ok: true, next: { done: false, candidateName: "Jay", anchorName: "Dave", informativeVotes: 1, votesNeeded: 5 } })
      .mockResolvedValueOnce({ ok: true, next: { done: true } });

    renderWithTheme(<KnowPlayerCard eventId="e1" />);
    const card = await screen.findByTestId("know-player-swipe-card");

    fireEvent.pointerDown(card, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(card, { clientX: 280, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(card, { clientX: 280, clientY: 100, pointerId: 1 });

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith("POST /api/events/{id}/know-player", {
        params: { id: "e1" },
        body: { candidateName: "Jay", anchorName: "Carol", choice: "candidate" },
      }),
    );

    const nextCard = await screen.findByTestId("know-player-swipe-card");
    apiRequest.mockClear();
    fireEvent.pointerDown(nextCard, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(nextCard, { clientX: 100, clientY: -80, pointerId: 1 });
    fireEvent.pointerUp(nextCard, { clientX: 100, clientY: -80, pointerId: 1 });

    expect(apiRequest).not.toHaveBeenCalledWith(
      "POST /api/events/{id}/know-player",
      expect.objectContaining({ body: expect.objectContaining({ choice: "skip" }) }),
    );
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it("a cancelled drag past the threshold posts nothing", async () => {
    apiRequest.mockResolvedValueOnce({
      done: false,
      candidateName: "Jay",
      anchorName: "Carol",
      informativeVotes: 0,
      votesNeeded: 5,
    });

    renderWithTheme(<KnowPlayerCard eventId="e1" />);
    const card = await screen.findByTestId("know-player-swipe-card");
    fireEvent.pointerDown(card, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(card, { clientX: 300, clientY: 100, pointerId: 1 });
    fireEvent.pointerCancel(card, { clientX: 300, clientY: 100, pointerId: 1 });

    await waitFor(() =>
      expect(apiRequest).not.toHaveBeenCalledWith(
        "POST /api/events/{id}/know-player",
        expect.anything(),
      ),
    );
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

  it("asks for the preferred candidate and reports unavailable when they are done", async () => {
    const onUnavailable = vi.fn();
    apiRequest.mockResolvedValueOnce({ done: true });

    renderWithTheme(<KnowPlayerCard eventId="e1" preferredCandidateName="Jay" onUnavailable={onUnavailable} />);

    await waitFor(() => expect(onUnavailable).toHaveBeenCalledTimes(1));
    expect(apiRequest).toHaveBeenCalledWith("GET /api/events/{id}/know-player", {
      params: { id: "e1" },
      query: { candidate: "Jay" },
    });
  });

  it("renders the all-done empty state only when asked (dialog variant)", async () => {
    apiRequest.mockResolvedValueOnce({ done: true });

    renderWithTheme(<KnowPlayerCard eventId="e1" showEmptyState />);
    expect(await screen.findByTestId("know-player-all-done")).toBeInTheDocument();
  });
});
