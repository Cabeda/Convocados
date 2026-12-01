/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, vi, afterEach } from "vitest";
import { screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { PaymentMethodsList } from "~/components/PaymentMethodsList";

vi.mock("~/lib/useT", () => ({
  useT: () => (key: string) => key,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PaymentMethodsList copy", () => {
  it("copies an IBAN cleanly even when the payer nudge shows an amount", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    renderWithTheme(
      <PaymentMethodsList
        methods={[{ type: "iban", value: "PT50000201231234567890154" }]}
        amount={5}
        currency="EUR"
      />,
    );

    fireEvent.click(screen.getByRole("button"));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("PT50000201231234567890154"),
    );
    expect(writeText).not.toHaveBeenCalledWith(expect.stringContaining("5.00"));
  });

  it("keeps the amount suffix for free-text methods", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    renderWithTheme(
      <PaymentMethodsList
        methods={[{ type: "cash", value: "At the pitch" }]}
        amount={5}
        currency="EUR"
      />,
    );

    fireEvent.click(screen.getByRole("button"));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("At the pitch — 5.00€"),
    );
  });
});
