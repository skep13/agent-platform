import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ModelsPanel } from "../src/App";
import type { Info, ProviderStatus } from "../src/api";

const panel = (providers: ProviderStatus[]) => renderToStaticMarkup(createElement(ModelsPanel, { info: { providers } as unknown as Info, models: [], slots: null, onRefresh: () => undefined, refreshing: false }));

it("shows where a cloud's requests go, whose sign-in they use, and why it does not answer", () => {
  const route = "AWS Bedrock, us-east-1, with your AWS sign-in";
  expect(panel([{ id: "aws", online: true, models: 4, route }])).toContain(`${route}</span>`);
  expect(panel([{ id: "aws", online: false, models: 0, route, error: "aws: no AWS sign-in was found" }])).toContain(`${route}. aws: no AWS sign-in was found</span>`);
});

it("shows no such line for another provider", () => {
  expect(panel([{ id: "home", online: false, models: 0, error: "refused" }])).not.toContain("provider-route");
});
