import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, act } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { UpdateBanner } from "~/components/ResponsiveLayout";

type Listener = (event: Event) => void;

type StubRegistration = Pick<
  ServiceWorkerRegistration,
  "waiting" | "installing" | "addEventListener" | "removeEventListener"
>;
type StubContainer = Pick<
  ServiceWorkerContainer,
  "controller" | "register" | "addEventListener" | "removeEventListener"
>;

/**
 * Stub the browser surfaces UpdateBanner's effect touches. `hasController`
 * models whether a service worker already controlled the page when it loaded:
 * false on a very first visit, true on a normal reload or an update.
 */
function stubServiceWorker({ hasController }: { hasController: boolean }) {
  const listeners = new Map<string, Set<Listener>>();
  const registration: StubRegistration = {
    waiting: null,
    installing: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const serviceWorker: StubContainer = {
    controller: hasController ? ({} as ServiceWorker) : null,
    register: vi.fn(async () => registration as unknown as ServiceWorkerRegistration),
    addEventListener: vi.fn((type: string, listener: Listener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: Listener) => {
      listeners.get(type)?.delete(listener);
    }),
  };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: serviceWorker,
  });
  const fire = (type: string) => {
    for (const listener of listeners.get(type) ?? []) listener(new Event(type));
  };
  return { serviceWorker, fire };
}

let restoreLocation: (() => void) | undefined;

function stubReload() {
  const reload = vi.fn();
  const original = window.location;
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      href: original.href,
      origin: original.origin,
      pathname: original.pathname,
      search: original.search,
      hash: original.hash,
      reload,
    },
  });
  restoreLocation = () => {
    Object.defineProperty(window, "location", { configurable: true, value: original });
  };
  return reload;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  restoreLocation?.();
  restoreLocation = undefined;
});

describe("UpdateBanner — asking the page to reload when a worker takes control", () => {
  it("does not reload when the first service worker claims the page", async () => {
    const reload = stubReload();
    const { fire } = stubServiceWorker({ hasController: false });

    renderWithTheme(<UpdateBanner />);
    await act(async () => { await Promise.resolve(); });
    act(() => { fire("controllerchange"); });

    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads when a newer worker takes over a page that was already controlled", async () => {
    const reload = stubReload();
    const { fire } = stubServiceWorker({ hasController: true });

    renderWithTheme(<UpdateBanner />);
    await act(async () => { await Promise.resolve(); });
    act(() => { fire("controllerchange"); });

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("still reloads on a later update after the first worker claimed the page", async () => {
    const reload = stubReload();
    const { fire } = stubServiceWorker({ hasController: false });

    renderWithTheme(<UpdateBanner />);
    await act(async () => { await Promise.resolve(); });

    // The first claim is the install: no reload.
    act(() => { fire("controllerchange"); });
    expect(reload).not.toHaveBeenCalled();

    // A later replacement is an update: reload exactly once.
    act(() => { fire("controllerchange"); });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
