/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, afterEach } from "vitest";
import { screen, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import AppsSection from "~/components/AppsSection";
import { translations } from "~/lib/i18n";

afterEach(() => cleanup());

const STORE_URL = "https://play.google.com/store/apps/details?id=com.cabeda.Convocados";
const KO_FI_URL = "https://ko-fi.com/cabeda";
const GITHUB_SPONSORS_URL = "https://github.com/sponsors/Cabeda";
const DOCS_URL = "/docs/mobile";

describe("AppsSection", () => {
  it("renders the general support heading, not an iPhone campaign heading", () => {
    renderWithTheme(<AppsSection />);
    expect(
      screen.getByRole("heading", { name: /Support the project/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /iPhone/i })).not.toBeInTheDocument();
  });

  it("describes support as covering hosting and Google Play costs", () => {
    renderWithTheme(<AppsSection />);
    expect(screen.getByText(/hosting and Google Play costs/i)).toBeInTheDocument();
  });

  it("shows no fundraising progress bar or raised total", () => {
    renderWithTheme(<AppsSection />);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByText(/of \$100 raised/i)).not.toBeInTheDocument();
  });

  it("links the primary CTA to the general Ko-fi page in a new tab with safe attrs", () => {
    renderWithTheme(<AppsSection />);
    const link = screen.getByRole("link", { name: /Support on Ko-fi/i });
    expect(link).toHaveAttribute("href", KO_FI_URL);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
    expect(link).toHaveAttribute("rel", expect.stringContaining("noreferrer"));
  });

  it("does not link to the retired Ko-fi iOS goal anywhere", () => {
    renderWithTheme(<AppsSection />);
    for (const link of screen.getAllByRole("link")) {
      expect(link.getAttribute("href") ?? "").not.toContain("goal?g=20");
    }
    expect(screen.queryByRole("link", { name: /Help fund the iOS app/i })).not.toBeInTheDocument();
  });

  it("links GitHub Sponsors for monthly support", () => {
    renderWithTheme(<AppsSection />);
    const link = screen.getByRole("link", { name: /Prefer monthly support\? GitHub Sponsors/i });
    expect(link).toHaveAttribute("href", GITHUB_SPONSORS_URL);
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("keeps the Android app CTA present", () => {
    renderWithTheme(<AppsSection />);
    const link = screen.getByRole("link", { name: /Get the Android app/i });
    expect(link).toHaveAttribute("href", STORE_URL);
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("links to the mobile apps docs for more info", () => {
    renderWithTheme(<AppsSection />);
    const link = screen.getByRole("link", { name: /Learn more about the mobile apps/i });
    expect(link).toHaveAttribute("href", DOCS_URL);
  });
});

describe("AppsSection locale keys", () => {
  it("has no iosFund* keys in any locale", () => {
    for (const [locale, messages] of Object.entries(translations)) {
      const keys = Object.keys(messages).filter((key) => key.startsWith("iosFund"));
      expect(keys, locale).toEqual([]);
    }
  });

  it("has general support copy in every locale with no iOS or Apple Developer promise", () => {
    for (const [locale, messages] of Object.entries(translations)) {
      for (const key of ["supportProjectHeading", "supportProjectBody", "supportProjectCta", "supportProjectMonthly"]) {
        const value = (messages as Record<string, string>)[key];
        expect(value, `${locale}.${key}`).toBeTruthy();
        expect(value, `${locale}.${key}`).not.toMatch(/iPhone|iOS app|Apple Developer/i);
      }
    }
  });
});
