import assert from "node:assert/strict";
import test from "node:test";
import { CommandSecretStore, type Runner } from "./keyring.js";

test("linux keyring writes the secret on stdin, not on the command line", async () => {
  const calls: { command: string; args: string[]; input?: string }[] = [];
  const run: Runner = async (command, args, input) => {
    calls.push({ command, args, input });
    if (args[0] === "lookup") return { code: 0, stdout: "session-cookie\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const store = new CommandSecretStore("linux", run);
  assert.equal(await store.available(), true);
  await store.set("session-cookie");
  const stored = calls.find((call) => call.args[0] === "store");
  assert.ok(stored);
  assert.equal(stored?.input, "session-cookie");
  assert.equal(stored?.args.includes("session-cookie"), false);
  assert.equal(await store.get(), "session-cookie");
});
