import { expect, it } from "vitest";
import { smokeStatus } from "@ai-content-studio/extension-api";
import { activate } from "./activate";

it("returns the agreed smoke response", () => {
  expect(activate().ping()).toBe(smokeStatus);
});
