// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { UiModel, UiRuntimeCatalog } from "../../shared/contracts";
import { createMemoryStorage } from "../../workbench/client-storage";
import { ClientStorageProvider } from "../client-storage-context";
import { ModelNotice, modelNotice } from "./ModelNotice";

const current: UiModel = { provider: "gateway", id: "series-1", name: "One", upgrade: "series-2" };
const target: UiModel = { provider: "gateway", id: "series-2", name: "Two", availableSince: Date.now() };
const live = [current, target];
const catalog: UiRuntimeCatalog = { kind: "kit:work", models: live, thinkingLevels: {} };
const settings = { modelPreferences: {}, modelPrices: {} };
const inputs = { current, catalog, live, settings };
afterEach(cleanup);

it("uses the actual account and thread offerings, respects hidden models and ignores failed probes", () => {
  expect(modelNotice(inputs)).toMatchObject({ target, direct: true, name: "Two" });
  expect(modelNotice({ ...inputs, live: [current] })).toBeUndefined();
  expect(modelNotice({ ...inputs, catalog: { ...catalog, status: "unavailable" } })).toBeUndefined();
  expect(modelNotice({ ...inputs, settings: { ...settings, modelPreferences: { "kit:work": { hidden: ["gateway/series-2"] } } } })).toBeUndefined();
  const other = { ...target, provider: "elsewhere" };
  expect(modelNotice({ ...inputs, live: [current, other], catalog: { ...catalog, models: [current, other] } })).toBeUndefined();
});

it("persists a dismissal per runtime and target, so a newer suggestion can still appear", () => {
  const storage = createMemoryStorage();
  const show = (next: UiRuntimeCatalog) => render(<ClientStorageProvider storage={storage}>
    <ModelNotice {...inputs} catalog={next} live={next.models} onSwitch={vi.fn()} onReview={vi.fn()} />
  </ClientStorageProvider>);
  show(catalog);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss suggestion for Two" }));
  expect(screen.queryByRole("status")).toBeNull();
  cleanup();
  show(catalog);
  expect(screen.queryByRole("status")).toBeNull();
  cleanup();
  show({ ...catalog, kind: "kit:personal" });
  expect(screen.getByRole("button", { name: "Switch to Two" })).toBeTruthy();
  cleanup();
  show({ ...catalog, models: [{ ...current, upgrade: "third" }, { ...target, id: "third", name: "Three" }] });
  expect(screen.getByRole("button", { name: "Switch to Three" })).toBeTruthy();
});

it("offers review when rates rise and never auto-switches", () => {
  const models: UiModel[] = [{ ...current, billing: "api-key", price: { input: 1, output: 1 } }, { ...target, billing: "api-key", price: { input: 1, output: 2 } }];
  const review = vi.fn(), change = vi.fn();
  render(<ClientStorageProvider storage={createMemoryStorage()}>
    <ModelNotice {...inputs} catalog={{ ...catalog, models }} onSwitch={change} onReview={review} />
  </ClientStorageProvider>);
  expect(screen.getByRole("status").textContent).toContain("Higher API rates");
  fireEvent.click(screen.getByRole("button", { name: "Review Two" }));
  expect(review).toHaveBeenCalledWith(target.id);
  expect(change).not.toHaveBeenCalled();
});

it("describes unranked discoveries as available, without claiming they are upgrades", () => {
  const models = [{ ...current, upgrade: undefined }, target];
  expect(modelNotice({ ...inputs, catalog: { ...catalog, models } })).toMatchObject({ target, direct: false });
  expect(modelNotice({ ...inputs, catalog: { ...catalog, models: [models[0]!, { ...target, releasedAt: "2001-01-01" }] } })).toBeUndefined();
});

it("checks cache rates and custom prices before offering a direct switch", () => {
  const models: UiModel[] = [
    { ...current, billing: "api-key", price: { input: 1, output: 2, cacheRead: 0.1 } },
    { ...target, billing: "api-key", price: { input: 1, output: 2, cacheRead: 0.8 } },
  ];
  const options = { ...inputs, catalog: { ...catalog, models } };
  expect(modelNotice(options)?.higher).toBe(true);
  const modelPrices = { "gateway/series-2": { input: 1, output: 2, cacheRead: 0.05 } };
  expect(modelNotice({ ...options, settings: { ...settings, modelPrices } })?.higher).toBe(false);
});
