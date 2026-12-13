// The server's CSRF token: until one arrives, requests go one at a time, so they can't each set a different cookie.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Api } from "../src/api.ts";

test("requests made together before there's a token go one at a time, and the first token is used", async () => {
  let inFlight = 0;
  let most = 0;
  const sent: string[] = [];
  const api = new Api(async (url, init) => {
    most = Math.max(most, ++inFlight);
    sent.push(`${init?.method} ${url.split("/").pop()} ${(init?.headers as Record<string, string>)["X-CSRFToken"] ?? "-"}`);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    return new Response("{}", { headers: { "X-CSRFToken": `token${sent.length}` } });
  });
  await Promise.all([api.get("setup"), api.post("salt", { username: "someone" })]);
  assert.equal(most, 1);
  assert.deepEqual(sent, ["GET setup -", "POST salt token1"]);
  await Promise.all([api.get("me"), api.get("devices")]);
  assert.equal(most, 2, "once there's a token, they go together");
});
