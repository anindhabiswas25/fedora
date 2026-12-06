/** Reference scenarios for the synthetic shop (tests and demos). */
import { SYNTHETIC_USER } from "./fixture.ts";
import type { Scenario } from "./scenario.ts";

export const CHECKOUT: Scenario = {
  id: "checkout-two-items",
  steps: [
    { op: "goto", path: "/login" },
    { op: "fill", testId: "email", value: SYNTHETIC_USER.email },
    { op: "fill", testId: "password", value: SYNTHETIC_USER.password },
    { op: "click", testId: "sign-in" },
    { op: "expectUrl", path: "/shop" },
    { op: "click", testId: "add-lamp" },
    { op: "click", testId: "add-desk" },
    { op: "expectText", testId: "cart-count", equals: "2" },
    { op: "click", testId: "checkout" },
    { op: "expectText", testId: "total", equals: "168.99" },
  ],
};
