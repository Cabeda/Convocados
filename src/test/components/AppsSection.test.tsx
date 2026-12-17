/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, afterEach } from "vitest";
import { screen, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { renderWithTheme } from "../render";
import AppsSection from "~/components/AppsSection";

afterEach(() => cleanup());

const STORE_URL = "https://play.google.com/store/apps/details?id=com.cabeda.Convocados";
const KO_FI_URL = "https://ko-fi.com/cabeda";
const GITHUB_SPONSORS_URL = "https://github.com/sponsors/Cabeda";
const DOCS_URL = "/docs/mobile";
const LOCALES = ["en", "pt", "es", "fr", "de", "it"];

function localeKeys(locale: string): Set<string> {
  const source = readFileSync(resolve(__dirname, `../../lib/i18n/${locale}.ts`), "utf-8");
  const keys = new Set<string>();
  const regex = /^\s+(\w+):\s*"/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    keys.add(match[1]);
  }
  return keys;
}

describe("AppsSection", () => {
  it("renders a general Support the project heading", () => {
    renderWithTheme(<AppsSection />);
    expect(
      screen.getByRole("heading", { name: /Support the project/i }),
    ).toBeInTheDocument();
  });

  it("explains that support covers hosting and Google Play costs", () => {
    renderWithTheme(<AppsSection />);
    expect(screen.getByText(/covers hosting and Google Play costs/i)).toBeInTheDocument();
  });

  it("links the support CTA to the general Ko-fi page in a new tab with safe attrs", () => {
    renderWithTheme(<AppsSection />);
    const link = screen.getByRole("link", { name: /Support on Ko-fi/i });
    expect(link).toHaveAttribute("href", KO_FI_URL);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
    expect(link).toHaveAttribute("rel", expect.stringContaining("noreferrer"));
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

  it("no longer shows any part of the retired iOS fundraising campaign", () => {
    renderWithTheme(<AppsSection />);
    expect(
      screen.queryByRole("heading", { name: /Help bring Convocados to iPhone/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByText(/\$\d+ of \$100 raised/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /Help fund the iOS app/i }),
    ).not.toBeInTheDocument();
    expect(document.querySelector('a[href*="goal?g=20"]')).not.toBeInTheDocument();
  });
});

describe("Retired iOS campaign data and keys", () => {
  it("no longer exports the iOS campaign or its progress helper", async () => {
    const campaign = await import("~/lib/campaign");
    expect(campaign).not.toHaveProperty("IOS_CAMPAIGN");
    expect(campaign).not.toHaveProperty("campaignProgressPercent");
  });

  for (const locale of LOCALES) {
    it(`${locale} has supportProject keys and no iosFund keys`, () => {
      const keys = localeKeys(locale);
      for (const key of [
        "supportProjectHeading",
        "supportProjectBody",
        "supportProjectCta",
        "supportProjectMonthly",
        "appsLearnMore",
      ]) {
        expect(keys.has(key), `${key} missing from ${locale}`).toBe(true);
      }
      for (const key of [
        "iosFundHeading",
        "iosFundBody",
        "iosFundCta",
        "iosFundMonthly",
        "iosFundProgress",
      ]) {
        expect(keys.has(key), `${key} still present in ${locale}`).toBe(false);
      }
    });
  }
});
