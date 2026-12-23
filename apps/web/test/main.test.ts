import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const order: string[] = [];
const login = vi.fn(async (_token: string) => void order.push("signed in"));

vi.mock("react-dom/client", () => ({ createRoot: () => ({ render: () => void order.push("shown") }) }));
vi.mock("../src/App", () => ({ App: () => null }));
vi.mock("../src/Chat", () => ({ Chat: () => null }));
vi.mock("../src/Phone", () => ({ Phone: () => null }));
vi.mock("../src/Help", () => ({ Help: () => null }));
vi.mock("../src/pwa", () => ({ registerPwa: async () => undefined }));
vi.mock("../src/styles.css", () => ({}));
vi.mock("../../../brand/snow/snow.js", () => ({}));
vi.mock("../src/api", () => ({ api: { login: (token: string) => login(token) } }));

async function openPage(hash: string, given: object = {}) {
  const location = { hash, pathname: "/", search: "", reload: vi.fn() };
  const history = { replaceState: vi.fn((_state: unknown, _title: string, url: string) => {
    order.push("address cleaned");
    location.hash = url.includes("#") ? url.slice(url.indexOf("#")) : "";
  }) };
  const policies: { httpEquiv: string; content: string }[] = [];
  const document = { getElementById: () => ({}), createElement: () => ({}), head: { append: (one: { httpEquiv: string; content: string }) => void policies.push(one) } };
  for (const [name, value] of Object.entries({ location, history, document, addEventListener: vi.fn(), window: { location, history, addEventListener: vi.fn(), ...given } })) vi.stubGlobal(name, value);
  await import("../src/main");
  await vi.waitFor(() => expect(order).toContain("shown"));
  return { location, policies };
}

beforeEach(() => {
  vi.resetModules();
  login.mockClear();
  order.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe("the start of the web app", () => {
  it("takes the token out of the address before it signs in or shows anything", async () => {
    const { location } = await openPage("#login=abc_-1&view=phone");
    expect(order).toEqual(["address cleaned", "signed in", "shown"]);
    expect(login.mock.calls).toEqual([["abc_-1"]]);
    expect(location.hash).toBe("#phone");
  });

  it("signs in with nothing when the address holds no token", async () => {
    await openPage("#phone");
    expect(order).toEqual(["shown"]);
    expect(login).not.toHaveBeenCalled();
  });

  it("refuses plain http elsewhere in the phone app, and changes nothing in a browser", async () => {
    expect((await openPage("#phone")).policies).toEqual([]);
    vi.resetModules();
    order.length = 0;
    const { policies } = await openPage("#phone", { __ANNEX_PHONE_APP__: { key: async () => "" }, __TAURI__: { core: { invoke: vi.fn() } } });
    expect(policies).toHaveLength(1);
    expect(policies[0]!.httpEquiv).toBe("Content-Security-Policy");
    const sources = policies[0]!.content.split(" ");
    expect(sources.slice(0, 3)).toEqual(["default-src", "'self'", "https:"]);
    expect(sources.filter((source) => /^http:|\*/.test(source))).toEqual(["http://ipc.localhost"]);
  });
});
