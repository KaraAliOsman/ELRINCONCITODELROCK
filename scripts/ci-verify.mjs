import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { writeFile, appendFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import crypto from "node:crypto";
async function freePort() {
  const probe = createServer();
  const port = await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address && typeof address !== "string") resolve(address.port);
      else reject(new Error("Could not allocate a local test port."));
    });
  });
  await new Promise((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}
const port = await freePort();
// Online payments run against a mock Mercado Pago API started by
// scripts/test-payments.mjs on this port. No real credentials are used.
const mockPort = await freePort();
// The assistant runs against a mock OpenRouter in scripts/test-assistant.mjs.
const aiPort = await freePort();
const webhookSecret = crypto.randomBytes(32).toString("hex");
const password = crypto.randomBytes(24).toString("hex");
await writeFile(
  ".dev.vars",
  "ADMIN_PASSWORD=" +
    password +
    "\nSESSION_SECRET=" +
    crypto.randomBytes(48).toString("hex") +
    "\nMP_ACCESS_TOKEN=TEST-mock-" +
    crypto.randomBytes(16).toString("hex") +
    "\nMP_WEBHOOK_SECRET=" +
    webhookSecret +
    "\nMP_API_BASE=http://127.0.0.1:" +
    mockPort +
    "\nOPENROUTER_API_KEY=mock-" +
    crypto.randomBytes(8).toString("hex") +
    "\nEDGE_CACHE=off" +
    "\nOPENROUTER_BASE=http://127.0.0.1:" +
    aiPort +
    "\n",
);
const server = spawn(
  process.execPath,
  ["node_modules/wrangler/bin/wrangler.js", "dev", "--port", String(port)],
  { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
);
let output = "";
// Worker logs are kept in a file so the tests can check what the Worker logged.
const workerLog = path.join(tmpdir(), `rinconcito-worker-${process.pid}.log`);
await writeFile(workerLog, "");
let logWrite = Promise.resolve();
const capture = (d) => {
  output += d;
  logWrite = logWrite.then(() => appendFile(workerLog, d));
};
server.stdout.on("data", capture);
server.stderr.on("data", capture);
try {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    if (server.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready)
    throw new Error("Local Worker did not start: " + output.slice(-2000));
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/test-store.mjs"], {
      stdio: "inherit",
      env: {
        ...process.env,
        ADMIN_PASSWORD: password,
        TEST_URL: `http://127.0.0.1:${port}`,
        TEST_WORKER_LOG: workerLog,
      },
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", resolve);
  });
  if (result !== 0) process.exitCode = result || 1;
  const payments = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/test-payments.mjs"], {
      stdio: "inherit",
      env: {
        ...process.env,
        ADMIN_PASSWORD: password,
        BASE_URL: `http://127.0.0.1:${port}`,
        MP_WEBHOOK_SECRET: webhookSecret,
        MOCK_MP_PORT: String(mockPort),
      },
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", resolve);
  });
  if (payments !== 0) process.exitCode = payments || 1;
  const excel = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/test-excel-sync.mjs"], {
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", resolve);
  });
  if (excel !== 0) process.exitCode = excel || 1;
  const assistant = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/test-assistant.mjs"], {
      stdio: "inherit",
      env: {
        ...process.env,
        ADMIN_PASSWORD: password,
        BASE_URL: `http://127.0.0.1:${port}`,
        MOCK_AI_PORT: String(aiPort),
      },
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", resolve);
  });
  if (assistant !== 0) process.exitCode = assistant || 1;
  const passwordTest = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/test-password.mjs"], {
      stdio: "inherit",
      env: { ...process.env, ADMIN_PASSWORD: password, BASE_URL: `http://127.0.0.1:${port}` },
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", resolve);
  });
  if (passwordTest !== 0) process.exitCode = passwordTest || 1;
} finally {
  server.kill("SIGTERM");
  await logWrite.catch(() => {});
  await rm(workerLog, { force: true });
}
