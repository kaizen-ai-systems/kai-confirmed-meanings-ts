import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import test from "node:test";

// Exercise the actual CLI and published SDK. Check the entire HTTP conversation,
// including that the CLI stops when it should. Never load a developer's .env.
async function run(steps, { env = {}, exit = 0 } = {}) {
  const mockKey = "test-only";
  const requests = [];
  const keys = [];
  const server = createServer(async (req, res) => {
    const raw = await text(req);
    const step = steps[requests.length];
    requests.push({
      method: req.method, path: req.url, body: raw ? JSON.parse(raw) : undefined,
      auth: req.headers.authorization,
    });
    keys.push(req.headers["idempotency-key"]);
    res.writeHead(step ? step.status ?? 200 : 500, { "Content-Type": "application/json" });
    res.end(JSON.stringify(step?.reply ?? { error: "Unexpected request" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const child = spawn(process.execPath, ["--experimental-strip-types", "src/confirmed-meanings.ts"], {
      timeout: 10_000,
      env: {
        ...env,
        KAIZEN_SOURCE_ID: "shop",
        KAIZEN_API_KEY: mockKey,
        KAIZEN_API_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      },
    });
    child.stdin.end();
    const [[code], stdout, stderr] = await Promise.all([
      once(child, "close"), text(child.stdout), text(child.stderr),
    ]);
    assert.equal(code, exit, stdout + stderr);
    assert.deepEqual(requests, steps.map(({ path, body }) => ({
      method: "POST", path, body, auth: "Bearer " + mockKey,
    })));
    return { stdout, stderr, keys };
  } finally {
    server.close();
  }
}

const optIn = { CONFIRM_DECODE: "true" };
const base = "/v1/akuma/sources/shop/confirmed-decodes";
const codeToMeaning = { 1: "Pending", 2: "Paid", 3: "Refunded" };
const digests = {
  evidenceDigest: "evidence", proposalDigest: "proposal", verificationDigest: "verification",
  objectSchemaFingerprint: "schema", targetBindingDigest: "binding",
};

// Separate the two overwrite signals. A new version can appear between calls.
function scenario({ dialect = "postgres", schema = "public", alreadyConfirmed = false, version = 0 } = {}) {
  const column = { sourceSchema: schema, sourceTable: "orders", sourceColumn: "status" };
  const target = { ...column, kind: "inline_dictionary" };
  const suggest = {
    path: base + "/suggest", body: column,
    reply: { ...column, mode: "codes", status: "ok", sourceType: "int", alreadyConfirmed, codes: ["1", "2"] },
  };
  const check = {
    path: base + "/check", body: { ...target, codeToMeaning },
    reply: {
      verdict: "DataCompatible", checks: [], target, digests,
      verificationId: "check-1", expiresAt: "2030-01-01T00:15:00Z", expectedActiveVersion: version,
      preview: { codeToMeaning, categoryOrScope: null },
      warnings: [{ code: "unused_declared_codes", unusedDeclaredCodeCount: 1 }],
    },
  };
  const confirmedAt = "2030-01-01T00:00:00Z";
  const confirm = {
    path: base + "/confirm", status: 201,
    body: { verificationId: "check-1", expectedActiveVersion: 0 },
    reply: {
      confirmedDecode: {
        id: "meaning-1", sourceId: "shop", state: "active", version: 1, target, digests,
        confirmedAt, supersededVersion: null, replayed: false,
      },
    },
  };
  const query = {
    path: "/v1/akuma/queries/interactive",
    body: { dialect, sourceId: "shop", mode: "sql-and-results", prompt: "How many orders are Paid?" },
    reply: { status: "completed", result: { rows: [{ count: 17 }] } },
  };
  const meaning = {
    ...column, id: "meaning-1", version: 1, proofKind: "inline_dictionary",
    confirmedBy: "owner", confirmedAt, promotionRecordDigest: "promotion",
  };
  return { suggest, check, confirm, query, meaning };
}

test("Postgres defaults to public and preview only, showing warnings before querying", async () => {
  const { suggest, check, query } = scenario();
  const { stdout } = await run([suggest, check, query]);
  assert.match(stdout, /Observed codes .*1.*2/);
  assert.match(stdout, /Preview .*Pending.*Paid.*Refunded/);
  assert.match(stdout, /unused_declared_codes/);
  assert.match(stdout, /Preview only/);
  assert.doesNotMatch(stdout, /Confirmed version/);
});

test("MySQL opt-in confirms the checked mapping and distinguishes used and drifted meanings", async () => {
  const { suggest, check, confirm, query, meaning } = scenario({ dialect: "mysql", schema: "store" });
  query.reply.confirmedSemantics = [meaning];
  query.reply.driftedSemantics = [{ id: "old-meaning", reason: "schema_changed" }];
  const env = { ...optIn, KAIZEN_DIALECT: "mysql", KAIZEN_SCHEMA: "store" };
  const { stdout, keys } = await run([suggest, check, confirm, query], { env });
  assert.match(keys[2], /^[a-f0-9-]{36}$/);
  assert.match(stdout, /Confirmed version 1/);
  assert.match(stdout, /Drifted meanings[\s\S]*schema_changed/);
  assert.match(stdout, /Confirmed meanings used[\s\S]*meaning-1/);
  assert.match(stdout, /17/);
});

for (const signal of [{ alreadyConfirmed: true }, { version: 2 }]) {
  test(`refuses overwrite with ${JSON.stringify(signal)} even when opted in`, async () => {
    const { suggest, check, query } = scenario(signal);
    const { stdout } = await run([suggest, check, query], { env: optIn });
    assert.match(stdout, /will not overwrite/);
    assert.doesNotMatch(stdout, /Confirmed version/);
  });
}

test("a refused inspection stops before checking", async () => {
  const { suggest } = scenario();
  suggest.reply = { mode: "codes", status: "refused", refusalReason: "too_many_codes", codes: [] };
  const { stdout } = await run([suggest], { env: optIn });
  assert.match(stdout, /Could not inspect codes.*too_many_codes/);
});

test("a contradicted dictionary cannot be confirmed", async () => {
  const { suggest, check } = scenario();
  check.reply = { verdict: "Contradicted", reason: "Missing code", failedCheck: "coverage", checks: [] };
  const { stdout } = await run([suggest, check], { env: optIn });
  assert.match(stdout, /Nothing confirmed.*Contradicted/);
});

test("409 stops for a fresh review if the version changed after checking", async () => {
  const { suggest, check, confirm } = scenario();
  const conflict = { ...confirm, status: 409, reply: { error: "Conflict", code: "version_changed" } };
  const { stderr } = await run([suggest, check, conflict], { env: optIn, exit: 1 });
  assert.match(stderr, /Review the mapping again.*version_changed/);
});

test("404 explains source ownership and feature access", async () => {
  const { suggest } = scenario();
  const missing = { ...suggest, status: 404, reply: { error: "Unavailable" } };
  const { stderr } = await run([missing], { exit: 1 });
  assert.match(stderr, /Check source ownership.*404/);
});
