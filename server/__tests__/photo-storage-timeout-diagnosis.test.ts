/**
 * Diagnostic characterization, not desired repaired behavior. Extract the actual
 * TypeScript AST bodies so no production refactor or provider/blob access is needed.
 * Invoked by the registered routes.test.ts workload, not as a second test module.
 */
import assert from "node:assert/strict";
import ts from "typescript";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import express from "express";
import type { TestContext } from "node:test";
import { canonicalPhysicalObjectKey } from "../replit_integrations/object_storage/objectStorageClient.mjs";
import { LabelScanResourceError, readBoundedScanImage } from "../lib/labelScanResources";

export async function diagnosePhotoStorageTimeouts(t: TestContext) {
  const photoRoutesSource = readFileSync("server/routes/photos.ts", "utf8");
  const photoRoutesAst = ts.createSourceFile("photos.ts", photoRoutesSource, ts.ScriptTarget.Latest, true);
  const routesSource = readFileSync("server/routes/scanner.ts", "utf8");
  const routesAst = ts.createSourceFile("routes.ts", routesSource, ts.ScriptTarget.Latest, true);
  let route: ts.Node | undefined;
  let loader: ts.Node | undefined;
  function visitPhotoRoutes(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(photoRoutesAst) === "app.get"
      && node.arguments[0]?.getText(photoRoutesAst) === '"/uploads/:filename"') {
      route = node.arguments.at(-1);
    }
    ts.forEachChild(node, visitPhotoRoutes);
  }
  function visitRoutes(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "loadPhotoBuffer") loader = node;
    ts.forEachChild(node, visitRoutes);
  }
  visitPhotoRoutes(photoRoutesAst);
  visitRoutes(routesAst);
  assert.ok(route);
  assert.ok(loader);
  const compile = (node: ts.Node, dependencies: Record<string, unknown>, declaration = false) => {
    const sourceFile = node.getSourceFile();
    const text = declaration
      ? `${node.getText(sourceFile)}\nreturn loadPhotoBuffer;`
      : `return (${node.getText(sourceFile)});`;
    const js = ts.transpileModule(text, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
    return new Function(...Object.keys(dependencies), js)(...Object.values(dependencies));
  };
  const directory = await fs.mkdtemp(path.join(tmpdir(), "photo-timeout-diagnosis-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filename = "controlled.jpg";
  const localPath = path.join(directory, filename);
  const outcomes: unknown[] = [];

  for (const realClock of [false, true]) {
    // All combinations on the deterministic clock; one actual five-second stall
    // on each real boundary independently checks the modeled timer behavior.
    for (const boundary of ["http", "internal", "internal-unbounded"] as const) {
      for (const mode of (realClock ? ["stall"] : ["true", "false", "reject", "stall", "denied"])) {
        if (boundary !== "http" && mode === "denied") continue;
        for (const local of (mode === "denied" || realClock ? [false] : [false, true])) {
          await (async () => {
            if (local) await fs.writeFile(localPath, "local-bytes");
            else await fs.rm(localPath, { force: true });
            let now = 0;
            const started = performance.now();
            const stamp = () => realClock ? Math.round(performance.now() - started) : now;
            const warnings: number[] = [];
            const timers = new Map<number, { callback: () => void; ms: number }>();
            let existsCalls = 0, cloudReads = 0, providerSettled = false;
            let completeProvider!: (value: [boolean]) => void;
            const pending = new Promise<[boolean]>(resolve => {
              completeProvider = value => { providerSettled = true; resolve(value); };
            });
            const provider = {
              exists() {
                existsCalls++;
                if (mode === "stall") return pending;
                providerSettled = true;
                return mode === "reject" ? Promise.reject(new Error("controlled rejection"))
                  : Promise.resolve([mode === "true"]);
              },
              createReadStream() { cloudReads++; return Readable.from(["cloud-bytes"]); },
              async download() { cloudReads++; return [Buffer.from("cloud-bytes")]; },
            };
            const dependencies = {
              path, fs, createReadStream, UPLOADS_DIR: directory,
              BUCKET_NAME: "isolated-never-contacted",
              useLocalBrowserTestImageStorage: false,
              toStorageObjectName: (key: string) => key,
              objectStorageClient: { bucket: () => ({ file: () => provider }) },
              storage: { getPhotoByStorageKey: async () => ({ sessionId: 1 }) },
              verifySessionAccess: async () => mode === "denied" ? null : ({ role: "owner" }),
              authStorage: { getUser: async () => { throw new Error("unexpected avatar lookup"); } },
              canonicalPhysicalObjectKey, LabelScanResourceError, readBoundedScanImage,
              console: { warn: () => warnings.push(stamp()), error: () => {} },
              setTimeout: (callback: () => void, ms: number) => {
                assert.equal(ms, 5000);
                const id = timers.size + 1;
                timers.set(id, { callback, ms });
                if (realClock) return setTimeout(() => { timers.delete(id); callback(); }, ms);
                return id;
              },
              clearTimeout: (id: number) => { timers.delete(id); },
            };
            let settle!: () => void;
            const requested = new Promise<void>(resolve => { settle = resolve; });
            const originalExists = provider.exists;
            provider.exists = () => { const result = originalExists(); settle(); return result; };
            let server: ReturnType<ReturnType<typeof express>["listen"]> | undefined;
            let operation: Promise<{ status: number; body: string }>;
            if (boundary === "http") {
              const app = express();
              app.get("/uploads/:filename", (req, _res, next) => {
                Object.assign(req, { user: { claims: { sub: "isolated-owner" } } });
                next();
              }, compile(route!, dependencies));
              server = app.listen(0, "127.0.0.1");
              await new Promise<void>(resolve => server!.once("listening", resolve));
              const address = server.address();
              assert.ok(address && typeof address !== "string");
              operation = fetch(`http://127.0.0.1:${address.port}/uploads/${filename}`, {
                signal: AbortSignal.timeout(15000),
              }).then(async res => ({ status: res.status, body: await res.text() }));
            } else {
              const load = compile(loader!, dependencies, true);
              operation = load(`/uploads/${filename}`, boundary === "internal" ? 1024 : undefined).then(
                (bytes: Buffer) => ({ status: 200, body: bytes.toString() }),
                (error: NodeJS.ErrnoException) => ({ status: 0, body: error.code }),
              );
            }
            try {
              if (mode !== "denied") await requested;
              if (mode === "stall" && !realClock) {
                // Let the race subscribe before firing its exact 5000ms timer.
                await Promise.resolve();
                now = 5000;
                for (const [id, timer] of timers) { timers.delete(id); timer.callback(); }
              }
              const result = await operation;
              const settledAt = stamp();
              if (mode === "denied") {
                assert.equal(result.status, 403);
                assert.equal(existsCalls, 0);
                assert.equal(timers.size, 0);
              } else {
                const success = mode === "true" || local;
                assert.equal(result.status, success ? 200 : boundary === "http" ? 404 : 0);
                if (success) assert.equal(result.body, mode === "true" ? "cloud-bytes" : "local-bytes");
                else if (boundary !== "http") assert.equal(result.body, "ENOENT");
                assert.equal(cloudReads, mode === "true" ? 1 : 0);
                if (mode === "stall") {
                  assert.equal(warnings.length, 1);
                  assert.equal(providerSettled, false, "deadline did not cancel pending provider");
                  if (realClock) assert.ok(settledAt >= 4900 && settledAt < 14000);
                  completeProvider([true]);
                  await Promise.resolve();
                  assert.equal(cloudReads, 0, "late exists=true cannot repair completed fallback");
                } else {
                  assert.equal(warnings.length, 0, "no warning before deadline");
                  assert.equal(timers.size, 1, "completed request retains timer");
                  now = 5000;
                  for (const [id, timer] of timers) { timers.delete(id); timer.callback(); }
                  assert.deepEqual(warnings, [5000], "warning despite already completed read");
                }
              }
              outcomes.push({ boundary, mode, local, realClock, status: result.status,
                settledAt, warningAt: warnings, existsCalls, cloudReads });
            } finally {
              completeProvider([false]);
              if (server) {
                server.closeAllConnections();
                await new Promise<void>((resolve, reject) => server!.close(err => err ? reject(err) : resolve()));
              }
            }
          })();
        }
      }
    }
  }
  t.diagnostic(JSON.stringify({ source: "server/routes/photos.ts and server/routes/scanner.ts AST bodies", outcomes }));
}
