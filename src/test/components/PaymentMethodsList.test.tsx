import { describe, it, expect, vi, afterEach } from "vitest";
import { screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { PaymentMethodsList } from "~/components/PaymentMethodsList";
import { PayVia } from "~/components/event/story/PayVia";

vi.mock("~/lib/useT", () => ({
  useT: () => (key: string) => key,
}));

const IBAN = "PT50000201231234567890154";

function stubClipboard(writeText: unknown) {
  vi.stubGlobal("navigator", { clipboard: { writeText } });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PaymentMethodsList copy", () => {
  it("copies an IBAN cleanly even when the payer nudge shows an amount", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);

    renderWithTheme(
      <PaymentMethodsList
        methods={[{ type: "iban", value: IBAN }]}
        amount={5}
        currency="EUR"
      />,
    );

    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(IBAN));
    expect(writeText).not.toHaveBeenCalledWith(expect.stringContaining("5.00"));
  });

  it("keeps the amount suffix for free-text methods", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);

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

  it("reveals the full IBAN when the clipboard refuses, so it can be copied by hand", async () => {
    stubClipboard(vi.fn().mockRejectedValue(new DOMException("no", "NotAllowedError")));

    renderWithTheme(
      <PaymentMethodsList
        methods={[{ type: "iban", value: IBAN }]}
        amount={5}
        currency="EUR"
      />,
    );

    expect(screen.getByText(/PT50 •••• 0154/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button"));

    expect(await screen.findByText(IBAN)).toBeInTheDocument();
    expect(screen.getByText("paymentMethodCopyFailed")).toBeInTheDocument();
  });
});

describe("PayVia copy", () => {
  it("copies the full IBAN when the clipboard accepts it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);

    renderWithTheme(
      <PayVia methods={[{ type: "iban", value: IBAN }]} amount={5} currency="EUR" />,
    );

    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(IBAN));
  });

  it("reveals the full IBAN when the clipboard refuses, so it can be copied by hand", async () => {
    stubClipboard(vi.fn().mockRejectedValue(new DOMException("no", "NotAllowedError")));

    renderWithTheme(
      <PayVia methods={[{ type: "iban", value: IBAN }]} amount={5} currency="EUR" />,
    );

    expect(screen.getByText(/PT50 •••• 0154/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button"));

    expect(await screen.findByText(new RegExp(IBAN))).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("paymentMethodCopyFailed");
  });
});
