import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { test } from "node:test";
import {
  buildInviteEmailMime,
  createInviteEmailHandler,
  createInviteEmailRateLimiter,
  InviteEmailDeliveryError,
  type InviteEmail,
} from "../lib/inviteEmail";

type Fixture = {
  baseUrl: string;
  server: Server;
  links: Array<{
    id: number;
    token: string;
    sessionId: number;
    createdBy: string;
    isActive: boolean;
    usedCount: number;
    createdAt: Date;
    expiresAt: Date | null;
  }>;
  sent: InviteEmail[];
  activity: Array<{ sessionId: number; userId: string; linkId: number }>;
};

async function startFixture(sendEmail: (email: InviteEmail) => Promise<void> = async () => {}): Promise<Fixture> {
  const links: Fixture["links"] = [];
  const sent: InviteEmail[] = [];
  const activity: Fixture["activity"] = [];
  let nextId = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).user = {
      claims: {
        sub: req.get("x-fixture-user") || "owner",
        username: "fixture-owner",
      },
    };
    next();
  });
  app.post(
    "/api/sessions/:id/invite-links/email",
    createInviteEmailRateLimiter(),
    createInviteEmailHandler({
      verifySessionAccess: async (sessionId, userId) => userId === "missing"
        ? null
        : {
            session: { id: sessionId, name: "Receiving & Counting" },
            role: userId === "owner" ? "owner" : "editor",
          },
      createInviteLink: async (input) => {
        const link = {
          id: ++nextId,
          token: input.token,
          sessionId: input.sessionId,
          createdBy: input.createdBy,
          isActive: true,
          usedCount: 0,
          createdAt: new Date(),
          expiresAt: input.expiresAt ?? null,
        };
        links.push(link);
        return link;
      },
      createCollisionSafeInvite: async (create) => {
        const token = `fixture-token-${String(nextId + 1).padStart(24, "0")}`;
        return create(token);
      },
      revokeInviteLink: async (id) => {
        const link = links.find((candidate) => candidate.id === id);
        if (link) link.isActive = false;
      },
      logInviteActivity: async (sessionId, userId, _username, linkId) => {
        activity.push({ sessionId, userId, linkId });
      },
      sendEmail: async (email) => {
        sent.push(email);
        await sendEmail(email);
      },
      getCanonicalOrigin: () => "https://counting.example",
    }),
  );

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    server,
    links,
    sent,
    activity,
  };
}

async function postInvite(fixture: Fixture, email: string, userId = "owner") {
  return fetch(`${fixture.baseUrl}/api/sessions/42/invite-links/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-fixture-user": userId,
    },
    body: JSON.stringify({ email }),
    signal: AbortSignal.timeout(3000),
  });
}

async function closeFixture(fixture: Fixture) {
  fixture.server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    fixture.server.close((error) => error ? reject(error) : resolve());
  });
}

test("owner email invite sends a 7-day join URL and logs the invite", async (t) => {
  const fixture = await startFixture();
  t.after(() => closeFixture(fixture));
  const before = Date.now();

  const response = await postInvite(fixture, "teammate@example.com");
  assert.equal(response.status, 201);
  const link = await response.json() as Omit<Fixture["links"][number], "expiresAt" | "createdAt"> & {
    expiresAt: string;
    createdAt: string;
  };
  const expiresAt = new Date(link.expiresAt);
  assert.equal(link.isActive, true);
  assert.match(link.token, /^fixture-token-/);
  assert.equal(link.createdBy, "owner");
  assert.ok(expiresAt.getTime() >= before + 7 * 24 * 60 * 60 * 1000);
  assert.ok(expiresAt.getTime() <= Date.now() + 7 * 24 * 60 * 60 * 1000 + 1000);
  assert.deepEqual(fixture.sent, [{
    to: "teammate@example.com",
    sessionName: "Receiving & Counting",
    inviteUrl: `https://counting.example/j/${link.token}`,
  }]);
  assert.deepEqual(fixture.activity, [{ sessionId: 42, userId: "owner", linkId: link.id }]);
});

test("non-owners cannot send email invitations or create invite links", async (t) => {
  const fixture = await startFixture();
  t.after(() => closeFixture(fixture));

  const response = await postInvite(fixture, "teammate@example.com", "editor");
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), {
    message: "Only the session owner can send email invitations.",
  });
  assert.deepEqual(fixture.links, []);
  assert.deepEqual(fixture.sent, []);
  assert.deepEqual(fixture.activity, []);
});

test("invalid email addresses are rejected before link creation or delivery", async (t) => {
  const fixture = await startFixture();
  t.after(() => closeFixture(fixture));

  const response = await postInvite(fixture, "bad@example.com\r\nBcc: victim@example.com");
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { message: "Enter a valid email address." });
  assert.deepEqual(fixture.links, []);
  assert.deepEqual(fixture.sent, []);
});

test("invite MIME encodes unsafe session text and contains plain-text and HTML alternatives", () => {
  const raw = buildInviteEmailMime({
    to: "teammate@example.com",
    sessionName: "A\r\nBcc: victim@example.com <script>alert(1)</script>",
    inviteUrl: "https://counting.example/j/secure-token",
  });
  const headers = raw.split("\r\n\r\n", 1)[0];
  assert.match(headers, /^To: teammate@example\.com$/mu);
  assert.doesNotMatch(headers, /^Bcc:/imu);
  const unfoldedHeaders = headers.replace(/\r\n[ \t]/gu, " ");
  const subject = unfoldedHeaders.split("\r\n").find((line) => line.startsWith("Subject: "))?.slice(9);
  assert.ok(subject);
  const encodedWords = subject.match(/=\?UTF-8\?B\?[^?]+\?=/gu) ?? [];
  assert.ok(encodedWords.length > 0);
  assert.equal(encodedWords.join(" "), subject);
  assert.ok(encodedWords.every((word) => word.length <= 75));
  assert.throws(() => buildInviteEmailMime({
    to: "teammate@example.com\r\nBcc: victim@example.com",
    sessionName: "A session",
    inviteUrl: "https://counting.example/j/token",
  }), /valid email address/u);

  const boundary = headers.match(/boundary="([^"]+)"/u)?.[1];
  assert.ok(boundary);
  const sections = raw.split(`--${boundary}`).slice(1, -1);
  assert.equal(sections.length, 2);
  const bodies = sections.map((section) => {
    const normalized = section.replace(/^\r\n/u, "").replace(/\r\n$/u, "");
    const [partHeaders, encodedBody] = normalized.split("\r\n\r\n", 2);
    assert.match(partHeaders, /Content-Transfer-Encoding: base64/u);
    return Buffer.from(encodedBody.replace(/\r\n/gu, ""), "base64").toString("utf8");
  });
  assert.match(bodies[0], /A Bcc: victim@example\.com <script>alert\(1\)<\/script>/u);
  assert.match(bodies[1], /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
  assert.doesNotMatch(bodies[1], /<script>/iu);
  assert.match(bodies[0], /https:\/\/counting\.example\/j\/secure-token/u);
  assert.match(bodies[1], /href="https:\/\/counting\.example\/j\/secure-token"/u);
});

test("failed Gmail delivery revokes the invite link and does not log a sent invite", async (t) => {
  const fixture = await startFixture(async () => {
    throw new InviteEmailDeliveryError("Gmail delivery is unavailable right now.");
  });
  t.after(() => closeFixture(fixture));

  const response = await postInvite(fixture, "teammate@example.com");
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { message: "Gmail delivery is unavailable right now." });
  assert.equal(fixture.links.length, 1);
  assert.equal(fixture.links[0].isActive, false);
  assert.deepEqual(fixture.activity, []);
});

test("invite email requests are rate-limited per authenticated owner", async (t) => {
  const fixture = await startFixture();
  t.after(() => closeFixture(fixture));

  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await postInvite(fixture, `teammate${attempt}@example.com`);
    assert.equal(response.status, 201);
    await response.arrayBuffer();
  }
  const limited = await postInvite(fixture, "sixth@example.com");
  assert.equal(limited.status, 429);
  assert.deepEqual(await limited.json(), {
    message: "Too many invitation emails. Please wait before sending another.",
  });
  assert.equal(fixture.links.length, 5);
  assert.equal(fixture.sent.length, 5);
});
