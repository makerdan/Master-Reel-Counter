/**
 * @feature folder-expand
 * Guards folder auto-expand behaviour: after creating a folder and moving a
 * session into it (via the inline create-and-move flow) the folder must be
 * expanded and the session visible. The second sub-test guards the parity
 * case where moving a session via the "Move to Folder" dropdown should *also*
 * auto-expand the target folder — a behaviour that is easily missed when only
 * the create-and-move path is tested.
 */
import pg from "pg";
import type { Page } from "@playwright/test";
import { test, expect, createSessionViaApi } from "./fixtures";

type FolderRecord = {
  id: number;
  name: string;
  parentFolderId: number | null;
  deletedAt: string | null;
  sortOrder?: number;
  trashedFromParentFolderId?: number | null;
};

async function expectOk(response: {
  ok(): boolean;
  status(): number;
  text(): Promise<string>;
}) {
  if (!response.ok()) {
    throw new Error(`Expected successful API response, received ${response.status()}: ${await response.text()}`);
  }
}

async function createFolder(
  request: Parameters<typeof createSessionViaApi>[0],
  name: string,
  parentFolderId: number | null = null,
): Promise<FolderRecord> {
  const created = await request.post("/api/folders", { data: { name } });
  await expectOk(created);
  let folder = await created.json() as FolderRecord;
  if (parentFolderId !== null) {
    const moved = await request.patch(`/api/folders/${folder.id}`, { data: { parentFolderId } });
    await expectOk(moved);
    folder = await moved.json() as FolderRecord;
  }
  return folder;
}

async function getFolders(request: Parameters<typeof createSessionViaApi>[0]) {
  const response = await request.get("/api/folders");
  await expectOk(response);
  return response.json() as Promise<FolderRecord[]>;
}

async function moveSessionToFolder(
  request: Parameters<typeof createSessionViaApi>[0],
  sessionId: number,
  folderId: number | null,
) {
  const response = await request.post(`/api/sessions/${sessionId}/move`, { data: { folderId } });
  await expectOk(response);
  return response.json() as Promise<{ id: number; folderId: number | null }>;
}

async function openCreateAndMoveConflict(
  page: Page,
  sessionId: number,
  folderName: string,
) {
  await page.goto("/");
  await page.getByTestId(`button-session-menu-${sessionId}`).click();
  await page.getByTestId(`menu-move-session-${sessionId}`).click();
  await page.getByTestId(`menu-create-folder-${sessionId}`).click();
  await page.getByTestId("input-inline-folder-name").fill(folderName);
  await page.getByTestId("button-create-folder-and-move").click();
  await expect(page.getByTestId("dialog-folder-conflict")).toBeVisible();
}

async function openNewFolderConflict(page: Page, folderName: string, existingFolderId: number) {
  await page.goto("/");
  const existingFolderSection = page.locator(`#folder-section-${existingFolderId}`);
  const existingFolderContent = existingFolderSection.locator("xpath=..");
  await expect(existingFolderSection).toBeVisible();
  if (await existingFolderContent.getAttribute("data-state") !== "closed") {
    await page.getByTestId(`button-toggle-folder-${existingFolderId}`).click();
  }
  await expect(existingFolderContent).toHaveAttribute("data-state", "closed");
  await page.getByTestId("button-new-folder").click();
  await page.getByTestId("input-folder-name").fill(folderName);
  await page.getByTestId("button-create-folder").click();
  await expect(page.getByTestId("dialog-folder-conflict")).toBeVisible();
}

async function expectSessionInFolder(
  page: Page,
  request: Parameters<typeof createSessionViaApi>[0],
  sessionId: number,
  folderId: number,
) {
  await expect.poll(async () => {
    const response = await request.get(`/api/sessions/${sessionId}`);
    await expectOk(response);
    return (await response.json() as { folderId: number | null }).folderId;
  }).toBe(folderId);

  await expect(
    page.locator(`#folder-section-${folderId}`).getByTestId(`card-session-${sessionId}`),
  ).toBeVisible();
}

async function expectSessionRemainsInFolder(
  request: Parameters<typeof createSessionViaApi>[0],
  sessionId: number,
  folderId: number,
) {
  await expect.poll(async () => {
    const response = await request.get(`/api/sessions/${sessionId}`);
    await expectOk(response);
    return (await response.json() as { folderId: number | null }).folderId;
  }).toBe(folderId);
}

async function permanentlyRemoveFolder(
  request: Parameters<typeof createSessionViaApi>[0],
  folderId: number,
) {
  const trashed = await request.delete(`/api/folders/${folderId}`);
  await expectOk(trashed);
  const deleted = await request.delete(`/api/folders/${folderId}/permanent`);
  await expectOk(deleted);
}

test.describe("folder auto-expand @folder-expand", () => {
  test("explicit root choice before parent restore preserves the subtree and session", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const folderIds: number[] = [];
    const trackedFolder = async (name: string, parentFolderId: number | null = null) => {
      const folder = await createFolder(request, `${name} ${suffix}`, parentFolderId);
      folderIds.push(folder.id);
      return folder;
    };

    try {
      const parent = await trackedFolder("Root choice parent");
      const child = await trackedFolder("Root choice child", parent.id);
      const grandchild = await trackedFolder("Root choice grandchild", child.id);
      const session = await createSessionViaApi(request, `Root choice session ${suffix}`);
      cleanupIds.push(session.id);
      await moveSessionToFolder(request, session.id, child.id);
      const control = await trackedFolder("Untouched child", parent.id);
      const controlGrandchild = await trackedFolder("Untouched grandchild", control.id);
      const controlSession = await createSessionViaApi(request, `Untouched session ${suffix}`);
      cleanupIds.push(controlSession.id);
      await moveSessionToFolder(request, controlSession.id, control.id);

      await expectOk(await request.delete(`/api/folders/${parent.id}`));
      let active = await getFolders(request);
      expect(active.find((folder) => folder.id === parent.id)).toBeUndefined();
      for (const promoted of [child, control]) {
        expect(active.find((folder) => folder.id === promoted.id)).toMatchObject({
          parentFolderId: null,
          trashedFromParentFolderId: parent.id,
          deletedAt: null,
        });
      }

      // Same-location intent must clear the snapshot, not just actual moves.
      const explicitRoot = await request.patch(`/api/folders/${child.id}`, {
        data: { parentFolderId: null },
      });
      await expectOk(explicitRoot);
      expect(await explicitRoot.json()).toMatchObject({
        id: child.id,
        parentFolderId: null,
        trashedFromParentFolderId: null,
      });
      active = await getFolders(request);
      expect(active.find((folder) => folder.id === child.id)).toMatchObject({
        parentFolderId: null,
        trashedFromParentFolderId: null,
      });
      expect(active.find((folder) => folder.id === control.id)).toMatchObject({
        parentFolderId: null,
        trashedFromParentFolderId: parent.id,
      });

      await page.goto("/");
      await page.getByTestId("button-toggle-trash").click();
      await expect(page.getByTestId(`card-trash-folder-${parent.id}`)).toBeVisible();
      await page.getByTestId(`button-restore-folder-${parent.id}`).click();
      await expect(page.getByTestId(`card-trash-folder-${parent.id}`)).not.toBeVisible();
      active = await getFolders(request);
      expect(active.find((folder) => folder.id === parent.id)).toMatchObject({
        parentFolderId: null,
        deletedAt: null,
      });
      expect(active.find((folder) => folder.id === child.id)).toMatchObject({
        parentFolderId: null,
        trashedFromParentFolderId: null,
        deletedAt: null,
      });
      expect(active.find((folder) => folder.id === control.id)).toMatchObject({
        parentFolderId: parent.id,
        trashedFromParentFolderId: null,
        deletedAt: null,
      });
      for (const [descendant, owner, originalSession] of [
        [grandchild, child, session],
        [controlGrandchild, control, controlSession],
      ] as const) {
        expect(active.find((folder) => folder.id === descendant.id)).toMatchObject({
          parentFolderId: owner.id,
          trashedFromParentFolderId: null,
          deletedAt: null,
        });
        const sessionRead = await request.get(`/api/sessions/${originalSession.id}`);
        await expectOk(sessionRead);
        expect(await sessionRead.json()).toMatchObject({
          id: originalSession.id,
          folderId: owner.id,
          deletedAt: null,
        });
      }

      await page.reload();
      await expect(page.getByTestId(`folder-header-${parent.id}`)).toBeVisible();
      await expect(page.getByTestId(`folder-header-${child.id}`)).toBeVisible();
      await expect(page.getByTestId(`folder-header-${control.id}`)).not.toBeVisible();
      await page.getByTestId(`button-toggle-folder-${parent.id}`).click();
      await expect(page.getByTestId(`folder-header-${control.id}`)).toBeVisible();
      await page.getByTestId(`button-toggle-folder-${control.id}`).click();
      await expect(page.getByTestId(`folder-header-${controlGrandchild.id}`)).toBeVisible();
      await expect(page.getByTestId(`card-session-${controlSession.id}`)).toBeVisible();
      await page.getByTestId(`button-toggle-folder-${child.id}`).click();
      await expect(page.getByTestId(`folder-header-${grandchild.id}`)).toBeVisible();
      const sessionCard = page.getByTestId(`card-session-${session.id}`);
      await expect(sessionCard).toBeVisible();
      await expect(sessionCard).toContainText(session.name);
      await sessionCard.click();
      await expect(page).toHaveURL(new RegExp(`/session/${session.id}(?:\\?.*)?$`));
      await expect(page.getByTestId("text-session-name")).toHaveText(session.name);
    } finally {
      // Remove only this case's folders, descendants first, even after a failed assertion.
      for (const folderId of folderIds.reverse()) {
        await permanentlyRemoveFolder(request, folderId);
      }
    }
  });

  for (const metadataEdit of [
    {
      label: "renaming",
      update: (folder: FolderRecord) => ({ name: `${folder.name} renamed` }),
      expectedName: (folder: FolderRecord) => `${folder.name} renamed`,
      expectedSortOrder: undefined,
    },
    {
      label: "changing only sort order",
      update: () => ({ sortOrder: 37 }),
      expectedName: (folder: FolderRecord) => folder.name,
      expectedSortOrder: 37,
    },
  ]) {
    test(`${metadataEdit.label} a promoted folder preserves its restoration snapshot`, async ({
      page,
      request,
      cleanupIds,
    }) => {
      const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const folderIds: number[] = [];
      const trackedFolder = async (name: string, parentFolderId: number | null = null) => {
        const folder = await createFolder(request, `${name} ${suffix}`, parentFolderId);
        folderIds.push(folder.id);
        return folder;
      };

      try {
        const parent = await trackedFolder("Metadata restore parent");
        const child = await trackedFolder("Metadata restore child", parent.id);
        const grandchild = await trackedFolder("Metadata restore grandchild", child.id);
        const session = await createSessionViaApi(request, `Metadata restore session ${suffix}`);
        cleanupIds.push(session.id);
        await moveSessionToFolder(request, session.id, child.id);

        await expectOk(await request.delete(`/api/folders/${parent.id}`));
        const editResponse = await request.patch(`/api/folders/${child.id}`, {
          data: metadataEdit.update(child),
        });
        await expectOk(editResponse);
        expect(await editResponse.json()).toMatchObject({
          id: child.id,
          name: metadataEdit.expectedName(child),
          parentFolderId: null,
          trashedFromParentFolderId: parent.id,
          ...(metadataEdit.expectedSortOrder === undefined
            ? {}
            : { sortOrder: metadataEdit.expectedSortOrder }),
        });
        let active = await getFolders(request);
        expect(active.find((folder) => folder.id === child.id)).toMatchObject({
          name: metadataEdit.expectedName(child),
          parentFolderId: null,
          trashedFromParentFolderId: parent.id,
        });

        await page.goto("/");
        await page.getByTestId("button-toggle-trash").click();
        await expect(page.getByTestId(`card-trash-folder-${parent.id}`)).toBeVisible();
        await page.getByTestId(`button-restore-folder-${parent.id}`).click();
        await expect(page.getByTestId(`card-trash-folder-${parent.id}`)).not.toBeVisible();
        await page.reload();

        active = await getFolders(request);
        expect(active.find((folder) => folder.id === parent.id)).toMatchObject({
          deletedAt: null,
        });
        expect(active.find((folder) => folder.id === child.id)).toMatchObject({
          name: metadataEdit.expectedName(child),
          parentFolderId: parent.id,
          trashedFromParentFolderId: null,
          deletedAt: null,
        });
        expect(active.find((folder) => folder.id === grandchild.id)).toMatchObject({
          parentFolderId: child.id,
          trashedFromParentFolderId: null,
          deletedAt: null,
        });
        const sessionRead = await request.get(`/api/sessions/${session.id}`);
        await expectOk(sessionRead);
        expect(await sessionRead.json()).toMatchObject({
          id: session.id,
          folderId: child.id,
          deletedAt: null,
        });

        await expect(page.getByTestId(`folder-header-${parent.id}`)).toBeVisible();
        await page.getByTestId(`button-toggle-folder-${parent.id}`).click();
        await expect(page.getByTestId(`folder-header-${child.id}`)).toBeVisible();
        await page.getByTestId(`button-toggle-folder-${child.id}`).click();
        await expect(page.getByTestId(`folder-header-${grandchild.id}`)).toBeVisible();
        const sessionCard = page.getByTestId(`card-session-${session.id}`);
        await expect(sessionCard).toBeVisible();
        await sessionCard.click();
        await expect(page).toHaveURL(new RegExp(`/session/${session.id}(?:\\?.*)?$`));
        await expect(page.getByTestId("text-session-name")).toHaveText(session.name);
      } finally {
        for (const folderId of folderIds.reverse()) {
          await permanentlyRemoveFolder(request, folderId);
        }
      }
    });
  }

  test("parent-first and child-first trash and restore orders preserve the same hierarchy", async ({
    page,
    request,
  }) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const folderIds: number[] = [];
    const scenarios = [
      {
        label: "parent-first",
        trashOrder: ["parent", "child"],
        restoreOrder: ["child", "parent"],
      },
      {
        label: "child-first",
        trashOrder: ["child", "parent"],
        restoreOrder: ["parent", "child"],
      },
    ] as const;

    try {
      for (const scenario of scenarios) {
        const trackedFolder = async (name: string, parentFolderId: number | null = null) => {
          const folder = await createFolder(
            request,
            `${scenario.label} ${name} ${suffix}`,
            parentFolderId,
          );
          folderIds.push(folder.id);
          return folder;
        };
        const parent = await trackedFolder("parent");
        const child = await trackedFolder("child", parent.id);
        const grandchild = await trackedFolder("grandchild", child.id);
        const sibling = await trackedFolder("sibling", parent.id);
        const siblingGrandchild = await trackedFolder("sibling grandchild", sibling.id);
        const folders = { parent, child };

        for (const key of scenario.trashOrder) {
          await expectOk(await request.delete(`/api/folders/${folders[key].id}`));
        }
        for (const key of scenario.restoreOrder) {
          await expectOk(await request.post(`/api/folders/${folders[key].id}/restore`));
        }

        const active = await getFolders(request);
        expect(active.find((folder) => folder.id === parent.id)).toMatchObject({
          parentFolderId: null,
          deletedAt: null,
        });
        expect(active.find((folder) => folder.id === child.id)).toMatchObject({
          parentFolderId: parent.id,
          trashedFromParentFolderId: null,
          deletedAt: null,
        });
        expect(active.find((folder) => folder.id === grandchild.id)).toMatchObject({
          parentFolderId: child.id,
          trashedFromParentFolderId: null,
          deletedAt: null,
        });
        expect(active.find((folder) => folder.id === sibling.id)).toMatchObject({
          parentFolderId: parent.id,
          trashedFromParentFolderId: null,
          deletedAt: null,
        });
        expect(active.find((folder) => folder.id === siblingGrandchild.id)).toMatchObject({
          parentFolderId: sibling.id,
          trashedFromParentFolderId: null,
          deletedAt: null,
        });

        await page.reload();
        await expect(page.getByTestId(`folder-header-${parent.id}`)).toBeVisible();
        await page.getByTestId(`button-toggle-folder-${parent.id}`).click();
        await expect(page.getByTestId(`folder-header-${child.id}`)).toBeVisible();
        await expect(page.getByTestId(`folder-header-${sibling.id}`)).toBeVisible();
        await page.getByTestId(`button-toggle-folder-${child.id}`).click();
        await expect(page.getByTestId(`folder-header-${grandchild.id}`)).toBeVisible();
        await page.getByTestId(`button-toggle-folder-${sibling.id}`).click();
        await expect(page.getByTestId(`folder-header-${siblingGrandchild.id}`)).toBeVisible();
      }
    } finally {
      for (const folderId of folderIds.reverse()) {
        await permanentlyRemoveFolder(request, folderId);
      }
    }
  });

  test("a concurrent child move survives ancestor restoration without detaching siblings", async ({
    page,
    request,
  }) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const folderIds: number[] = [];
    const trackedFolder = async (name: string, parentFolderId: number | null = null) => {
      const folder = await createFolder(request, `${name} ${suffix}`, parentFolderId);
      folderIds.push(folder.id);
      return folder;
    };

    try {
      const parent = await trackedFolder("Concurrent restore parent");
      const child = await trackedFolder("Concurrent restore child", parent.id);
      const grandchild = await trackedFolder("Concurrent restore grandchild", child.id);
      const sibling = await trackedFolder("Concurrent restore sibling", parent.id);
      const destination = await trackedFolder("Concurrent restore destination");
      await expectOk(await request.delete(`/api/folders/${parent.id}`));

      const [move, restore] = await Promise.all([
        request.patch(`/api/folders/${child.id}`, { data: { parentFolderId: destination.id } }),
        request.post(`/api/folders/${parent.id}/restore`),
      ]);
      await expectOk(move);
      await expectOk(restore);

      const active = await getFolders(request);
      expect(active.find((folder) => folder.id === child.id)).toMatchObject({
        parentFolderId: destination.id,
        trashedFromParentFolderId: null,
        deletedAt: null,
      });
      expect(active.find((folder) => folder.id === grandchild.id)).toMatchObject({
        parentFolderId: child.id,
        trashedFromParentFolderId: null,
        deletedAt: null,
      });
      expect(active.find((folder) => folder.id === sibling.id)).toMatchObject({
        parentFolderId: parent.id,
        trashedFromParentFolderId: null,
        deletedAt: null,
      });

      await page.reload();
      await expect(page.getByTestId(`folder-header-${parent.id}`)).toBeVisible();
      await page.getByTestId(`button-toggle-folder-${parent.id}`).click();
      await expect(page.getByTestId(`folder-header-${sibling.id}`)).toBeVisible();
      await expect(page.getByTestId(`folder-header-${child.id}`)).not.toBeVisible();
      await page.getByTestId(`button-toggle-folder-${destination.id}`).click();
      await expect(page.getByTestId(`folder-header-${child.id}`)).toBeVisible();
      await page.getByTestId(`button-toggle-folder-${child.id}`).click();
      await expect(page.getByTestId(`folder-header-${grandchild.id}`)).toBeVisible();
    } finally {
      for (const folderId of folderIds.reverse()) {
        await permanentlyRemoveFolder(request, folderId);
      }
    }
  });

  test("parent trash, restore, and permanent deletion preserve nested folders and sessions", async ({
    page,
    request,
    cleanupIds,
    secondApprovedIdentity,
  }) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const secondDatabase = new pg.Client({
      connectionString: process.env.DATABASE_URL,
      statement_timeout: 10_000,
      connectionTimeoutMillis: 5_000,
    });
    let connected = false;
    let otherParentId: number | undefined;
    let otherChildId: number | undefined;
    let otherSessionId: number | undefined;
    try {
      await secondDatabase.connect();
      connected = true;
      const first = await createFolder(request, `Nested parent ${suffix}`);
      const child = await createFolder(request, `Nested child ${suffix}`, first.id);
      const grandchild = await createFolder(request, `Nested grandchild ${suffix}`, child.id);
      const session = await createSessionViaApi(request, `Nested session ${suffix}`);
      cleanupIds.push(session.id);
      await moveSessionToFolder(request, session.id, child.id);
      const moveTarget = await createFolder(request, `Nested move target ${suffix}`);

      const otherParent = await secondDatabase.query(
        `INSERT INTO folders (user_id, name) VALUES ($1, $2) RETURNING id`,
        [secondApprovedIdentity.userId, `Other parent ${suffix}`],
      );
      otherParentId = Number(otherParent.rows[0].id);
      const otherChild = await secondDatabase.query(
        `INSERT INTO folders (user_id, name, parent_folder_id) VALUES ($1, $2, $3) RETURNING id`,
        [secondApprovedIdentity.userId, `Other child ${suffix}`, otherParentId],
      );
      otherChildId = Number(otherChild.rows[0].id);
      const otherSession = await secondDatabase.query(
        `INSERT INTO counting_sessions (user_id, name, folder_id) VALUES ($1, $2, $3) RETURNING id`,
        [secondApprovedIdentity.userId, `Other session ${suffix}`, otherChildId],
      );
      otherSessionId = Number(otherSession.rows[0].id);

      const firstTrash = await request.delete(`/api/folders/${first.id}`);
      await expectOk(firstTrash);
      let active = await getFolders(request);
      expect(active.find((folder) => folder.id === child.id)?.parentFolderId).toBeNull();
      expect(active.find((folder) => folder.id === grandchild.id)?.parentFolderId).toBe(child.id);
      const sessionAfterDelete = await request.get(`/api/sessions/${session.id}`);
      expect(sessionAfterDelete.ok()).toBeTruthy();
      expect((await sessionAfterDelete.json()).folderId).toBe(child.id);

      await page.reload();
      await expect(page.locator(`[data-testid="folder-header-${child.id}"]`)).toBeVisible();
      await page.locator(`[data-testid="button-toggle-folder-${child.id}"]`).click();
      await expect(page.locator(`[data-testid="folder-header-${grandchild.id}"]`)).toBeVisible();
      await expect(page.locator(`[data-testid="card-session-${session.id}"]`)).toBeVisible();
      await page.locator(`[data-testid="button-toggle-folder-${grandchild.id}"]`).click();

      const firstRestore = await request.post(`/api/folders/${first.id}/restore`);
      await expectOk(firstRestore);
      active = await getFolders(request);
      expect(active.find((folder) => folder.id === child.id)?.parentFolderId).toBe(first.id);
      expect(active.find((folder) => folder.id === grandchild.id)?.parentFolderId).toBe(child.id);

      const secondParent = await createFolder(request, `Restore parent ${suffix}`);
      const secondChild = await createFolder(request, `Restore child ${suffix}`, secondParent.id);
      const secondGrandchild = await createFolder(request, `Restore grandchild ${suffix}`, secondChild.id);
      const restoreSession = await createSessionViaApi(request, `Restore session ${suffix}`);
      cleanupIds.push(restoreSession.id);
      await moveSessionToFolder(request, restoreSession.id, secondChild.id);
      await request.delete(`/api/folders/${secondParent.id}`);
      active = await getFolders(request);
      expect(active.find((folder) => folder.id === secondChild.id)?.parentFolderId).toBeNull();
      const restored = await request.post(`/api/folders/${secondParent.id}/restore`);
      await expectOk(restored);
      active = await getFolders(request);
      expect(active.find((folder) => folder.id === secondChild.id)?.parentFolderId).toBe(secondParent.id);
      expect(active.find((folder) => folder.id === secondGrandchild.id)?.parentFolderId).toBe(secondChild.id);

      const movedParent = await createFolder(request, `Moved parent ${suffix}`);
      const movedChild = await createFolder(request, `Moved child ${suffix}`, movedParent.id);
      const movedGrandchild = await createFolder(request, `Moved grandchild ${suffix}`, movedChild.id);
      await request.delete(`/api/folders/${movedParent.id}`);
      const explicitMove = await request.patch(`/api/folders/${movedChild.id}`, {
        data: { parentFolderId: moveTarget.id },
      });
      await expectOk(explicitMove);
      const movedRestore = await request.post(`/api/folders/${movedParent.id}/restore`);
      await expectOk(movedRestore);
      active = await getFolders(request);
      expect(active.find((folder) => folder.id === movedChild.id)?.parentFolderId).toBe(moveTarget.id);
      expect(active.find((folder) => folder.id === movedGrandchild.id)?.parentFolderId).toBe(movedChild.id);

      const permanentParent = await createFolder(request, `Permanent parent ${suffix}`);
      const permanentChild = await createFolder(request, `Permanent child ${suffix}`, permanentParent.id);
      const permanentGrandchild = await createFolder(request, `Permanent grandchild ${suffix}`, permanentChild.id);
      const permanentSession = await createSessionViaApi(request, `Permanent session ${suffix}`);
      cleanupIds.push(permanentSession.id);
      await moveSessionToFolder(request, permanentSession.id, permanentChild.id);
      await permanentlyRemoveFolder(request, permanentParent.id);
      active = await getFolders(request);
      expect(active.find((folder) => folder.id === permanentParent.id)).toBeUndefined();
      expect(active.find((folder) => folder.id === permanentChild.id)?.parentFolderId).toBeNull();
      expect(active.find((folder) => folder.id === permanentGrandchild.id)?.parentFolderId).toBe(permanentChild.id);
      const permanentSessionRead = await request.get(`/api/sessions/${permanentSession.id}`);
      expect(permanentSessionRead.ok()).toBeTruthy();
      expect((await permanentSessionRead.json()).folderId).toBe(permanentChild.id);
      await page.reload();
      await expect(page.locator(`[data-testid="folder-header-${permanentChild.id}"]`)).toBeVisible();
      await page.locator(`[data-testid="button-toggle-folder-${permanentChild.id}"]`).click();
      await expect(page.locator(`[data-testid="folder-header-${permanentGrandchild.id}"]`)).toBeVisible();
      await expect(page.locator(`[data-testid="card-session-${permanentSession.id}"]`)).toBeVisible();

      const otherRows = await secondDatabase.query(
        `SELECT f.id, f.parent_folder_id, f.trashed_from_parent_folder_id, s.id AS session_id, s.folder_id AS session_folder_id
         FROM folders f LEFT JOIN counting_sessions s ON s.folder_id = f.id
         WHERE f.id = ANY($1::int[]) ORDER BY f.id`,
        [[otherParentId, otherChildId]],
      );
      expect(otherRows.rows).toEqual([
        {
          id: otherParentId,
          parent_folder_id: null,
          trashed_from_parent_folder_id: null,
          session_id: null,
          session_folder_id: null,
        },
        {
          id: otherChildId,
          parent_folder_id: otherParentId,
          trashed_from_parent_folder_id: null,
          session_id: otherSessionId,
          session_folder_id: otherChildId,
        },
      ]);
    } finally {
      if (connected) {
        if (otherSessionId) await secondDatabase.query("DELETE FROM counting_sessions WHERE id = $1", [otherSessionId]);
        if (otherChildId) await secondDatabase.query("DELETE FROM folders WHERE id = $1", [otherChildId]);
        if (otherParentId) await secondDatabase.query("DELETE FROM folders WHERE id = $1", [otherParentId]);
      }
      await secondDatabase.end().catch(() => {});

      const active = await request.get("/api/folders").catch(() => null);
      if (active?.ok()) {
        const rows = await active.json() as FolderRecord[];
        for (const row of rows.filter((folder) => folder.name.endsWith(suffix))) {
          await request.delete(`/api/folders/${row.id}`).catch(() => {});
        }
      }
      const trash = await request.get("/api/folders/trash").catch(() => null);
      if (trash?.ok()) {
        const rows = await trash.json() as FolderRecord[];
        for (const row of rows.filter((folder) => folder.name.endsWith(suffix))) {
          await request.delete(`/api/folders/${row.id}/permanent`).catch(() => {});
        }
      }
    }
  });

  test("creating a folder and moving a session into it auto-expands the folder", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(
      request,
      `FolderExpand Create ${Date.now()}`,
    );
    cleanupIds.push(sess.id);

    // Capture the folder name before any UI interaction so the finally block
    // can always find and delete it via the API, even if an assertion fails.
    const folderName = `AutoExpand ${Date.now()}`;

    try {
      await page.reload();
      await page.waitForLoadState("domcontentloaded");

      // Open session context menu
      const menuBtn = page.locator(
        `[data-testid="button-session-menu-${sess.id}"]`,
      );
      await expect(menuBtn).toBeVisible({ timeout: 10_000 });
      await menuBtn.click();

      // Open the "Move to Folder" submenu to expose nested items
      const moveSubmenu = page.locator(
        `[data-testid="menu-move-session-${sess.id}"]`,
      );
      await expect(moveSubmenu).toBeVisible({ timeout: 5_000 });
      await moveSubmenu.click();

      // Click "Create folder and move" (nested inside the submenu)
      const createFolderItem = page.locator(
        `[data-testid="menu-create-folder-${sess.id}"]`,
      );
      await expect(createFolderItem).toBeVisible({ timeout: 5_000 });
      await createFolderItem.click();

      // Fill in folder name and submit
      const folderNameInput = page.locator(
        '[data-testid="input-inline-folder-name"]',
      );
      await expect(folderNameInput).toBeVisible({ timeout: 5_000 });
      await folderNameInput.fill(folderName);

      const createMoveBtn = page.locator(
        '[data-testid="button-create-folder-and-move"]',
      );
      await createMoveBtn.click();

      // Wait for the mutation to complete and the UI to update
      await page.waitForLoadState("domcontentloaded");

      // Find the newly created folder's header in the DOM
      const folderHeader = page
        .locator('[data-testid^="folder-header-"]')
        .filter({ hasText: folderName });
      await expect(folderHeader).toBeVisible({ timeout: 10_000 });

      // The session card must be visible (i.e., the folder is expanded)
      const sessionCard = page.locator(
        `[data-testid="card-session-${sess.id}"]`,
      );
      await expect(
        sessionCard,
        "Session card must be visible after create-and-move (folder should be auto-expanded)",
      ).toBeVisible({ timeout: 10_000 });
    } finally {
      // Always clean up: look up the folder by name via the API and delete it.
      // This runs even when an assertion fails before the folderHeader resolves.
      const foldersRes = await request.get("/api/folders").catch(() => null);
      if (foldersRes?.ok()) {
        const folders = (await foldersRes.json()) as { id: number; name: string }[];
        const matches = folders.filter((f) => f.name === folderName);
        for (const match of matches) {
          await request.delete(`/api/folders/${match.id}`).catch(() => {});
        }
      }
    }
  });

  test("moving a session via Move-to-Folder menu auto-expands the target folder", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(
      request,
      `FolderExpand Move ${Date.now()}`,
    );
    cleanupIds.push(sess.id);

    // Create a folder via API — capture its ID immediately for guaranteed cleanup
    const folderRes = await request.post("/api/folders", {
      data: { name: `MoveTarget ${Date.now()}` },
    });
    const folder = await folderRes.json() as { id: number };

    try {
      await page.goto("/");
      await page.waitForLoadState("domcontentloaded");

      // Collapse the folder first (it should be collapsed if empty)
      const toggleBtn = page.locator(
        `[data-testid="button-toggle-folder-${folder.id}"]`,
      );
      if (await toggleBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
        // Check if folder is currently expanded by seeing if sessions inside are visible
        const folderSection = page.locator(`#folder-section-${folder.id}`);
        const isOpen = await folderSection
          .locator('[data-testid^="card-session-"]')
          .first()
          .isVisible({ timeout: 1_000 })
          .catch(() => false);
        if (isOpen) {
          await toggleBtn.click();
          await page.waitForTimeout(300);
        }
      }

      // Open session context menu and move to the existing folder
      const menuBtn = page.locator(
        `[data-testid="button-session-menu-${sess.id}"]`,
      );
      await expect(menuBtn).toBeVisible({ timeout: 10_000 });
      await menuBtn.click();

      // Open the "Move to Folder" submenu
      const moveSubmenu = page.locator(
        `[data-testid="menu-move-session-${sess.id}"]`,
      );
      await expect(moveSubmenu).toBeVisible({ timeout: 5_000 });
      await moveSubmenu.click();

      // Click the specific target folder
      const moveFolderItem = page.locator(
        `[data-testid="menu-move-to-folder-${folder.id}-${sess.id}"]`,
      );
      await expect(moveFolderItem).toBeVisible({ timeout: 5_000 });
      await moveFolderItem.click();

      await page.waitForLoadState("domcontentloaded");

      // The session must be visible inside the target folder (i.e., folder is expanded)
      const sessionCard = page.locator(
        `[data-testid="card-session-${sess.id}"]`,
      );
      await expect(
        sessionCard,
        "Session card must be visible after Move-to-Folder (target folder should auto-expand)",
      ).toBeVisible({ timeout: 10_000 });
    } finally {
      // Always clean up the folder — runs even when an assertion fails mid-test
      await request.delete(`/api/folders/${folder.id}`).catch(() => {});
    }
  });

  test("create-and-move conflict rename sends the session to the chosen folder", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const conflictingName = `Conflict Rename ${suffix}`;
    const renamedName = `Renamed Destination ${suffix}`;
    const existingFolder = await createFolder(request, conflictingName);
    const session = await createSessionViaApi(request, `Conflict Rename Session ${suffix}`);
    cleanupIds.push(session.id);

    try {
      await openCreateAndMoveConflict(page, session.id, conflictingName);
      await page.getByTestId("option-rename").click();
      await page.getByTestId("input-rename-folder").fill(renamedName);
      await page.getByTestId("button-confirm-conflict").click();
      await expect(page.getByTestId("dialog-folder-conflict")).not.toBeVisible();

      await expect.poll(async () =>
        (await getFolders(request)).find((folder) => folder.name === renamedName)?.id,
      ).toBeDefined();
      const renamedFolder = (await getFolders(request)).find((folder) => folder.name === renamedName);
      expect(renamedFolder).toBeDefined();
      await expectSessionInFolder(page, request, session.id, renamedFolder!.id);
      await expect(
        page.locator(`#folder-section-${existingFolder.id}`).getByTestId(`card-session-${session.id}`),
      ).toHaveCount(0);
    } finally {
      const folders = await getFolders(request).catch(() => []);
      const folderIds = folders
        .filter((folder) => folder.name === conflictingName || folder.name === renamedName)
        .map((folder) => folder.id);
      for (const folderId of folderIds.reverse()) {
        await permanentlyRemoveFolder(request, folderId).catch(() => {});
      }
    }
  });

  test("create-and-move conflict auto-number sends the session to the numbered folder", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const conflictingName = `Conflict Number ${suffix}`;
    const numberedName = `${conflictingName} (1)`;
    const existingFolder = await createFolder(request, conflictingName);
    const session = await createSessionViaApi(request, `Conflict Number Session ${suffix}`);
    cleanupIds.push(session.id);

    try {
      await openCreateAndMoveConflict(page, session.id, conflictingName);
      await page.getByTestId("option-auto-number").click();
      await expect(page.getByTestId("option-auto-number")).toContainText(numberedName);
      await page.getByTestId("button-confirm-conflict").click();
      await expect(page.getByTestId("dialog-folder-conflict")).not.toBeVisible();

      await expect.poll(async () =>
        (await getFolders(request)).find((folder) => folder.name === numberedName)?.id,
      ).toBeDefined();
      const numberedFolder = (await getFolders(request)).find((folder) => folder.name === numberedName);
      expect(numberedFolder).toBeDefined();
      await expectSessionInFolder(page, request, session.id, numberedFolder!.id);
      await expect(
        page.locator(`#folder-section-${existingFolder.id}`).getByTestId(`card-session-${session.id}`),
      ).toHaveCount(0);
    } finally {
      const folders = await getFolders(request).catch(() => []);
      const folderIds = folders
        .filter((folder) => folder.name === conflictingName || folder.name === numberedName)
        .map((folder) => folder.id);
      for (const folderId of folderIds.reverse()) {
        await permanentlyRemoveFolder(request, folderId).catch(() => {});
      }
    }
  });

  test("create-and-move conflict merge opens the existing folder with the session", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const conflictingName = `Conflict Merge ${suffix}`;
    const existingFolder = await createFolder(request, conflictingName);
    const session = await createSessionViaApi(request, `Conflict Merge Session ${suffix}`);
    cleanupIds.push(session.id);

    try {
      await openCreateAndMoveConflict(page, session.id, conflictingName);
      const destination = page.locator(`#folder-section-${existingFolder.id}`);
      await expect(destination.locator("xpath=..")).toHaveAttribute("data-state", "closed");
      await page.getByTestId("option-merge").click();
      await page.getByTestId("button-confirm-conflict").click();
      await expect(page.getByTestId("dialog-folder-conflict")).not.toBeVisible();

      await expect(destination.locator("xpath=..")).toHaveAttribute("data-state", "open");
      await expectSessionInFolder(page, request, session.id, existingFolder.id);
    } finally {
      await permanentlyRemoveFolder(request, existingFolder.id).catch(() => {});
    }
  });

  test("New Folder conflict rename creates a folder without moving existing sessions", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const conflictingName = `New Folder Rename ${suffix}`;
    const renamedName = `New Folder Renamed ${suffix}`;
    const existingFolder = await createFolder(request, conflictingName);
    const session = await createSessionViaApi(request, `New Folder Rename Session ${suffix}`);
    cleanupIds.push(session.id);
    await moveSessionToFolder(request, session.id, existingFolder.id);

    try {
      await openNewFolderConflict(page, conflictingName, existingFolder.id);
      await page.getByTestId("option-rename").click();
      await page.getByTestId("input-rename-folder").fill(renamedName);
      await page.getByTestId("button-confirm-conflict").click();
      await expect(page.getByTestId("dialog-folder-conflict")).not.toBeVisible();

      await expect.poll(async () =>
        (await getFolders(request)).find((folder) => folder.name === renamedName)?.id,
      ).toBeDefined();
      const renamedFolder = (await getFolders(request)).find((folder) => folder.name === renamedName);
      expect(renamedFolder).toBeDefined();
      await expect(
        page.locator(`#folder-section-${renamedFolder!.id}`).locator("xpath=.."),
      ).toHaveAttribute("data-state", "open");
      await expectSessionRemainsInFolder(request, session.id, existingFolder.id);
    } finally {
      const folders = await getFolders(request).catch(() => []);
      const folderIds = folders
        .filter((folder) => folder.name === conflictingName || folder.name === renamedName)
        .map((folder) => folder.id);
      for (const folderId of folderIds.reverse()) {
        await permanentlyRemoveFolder(request, folderId).catch(() => {});
      }
    }
  });

  test("New Folder conflict stays actionable when a rename hits another existing folder", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const conflictingName = `New Folder Retry ${suffix}`;
    const secondConflictingName = `New Folder Retry Taken ${suffix}`;
    const renamedName = `New Folder Retry Renamed ${suffix}`;
    const firstFolder = await createFolder(request, conflictingName);
    const secondFolder = await createFolder(request, secondConflictingName);
    const firstSession = await createSessionViaApi(request, `New Folder Retry Session A ${suffix}`);
    const secondSession = await createSessionViaApi(request, `New Folder Retry Session B ${suffix}`);
    cleanupIds.push(firstSession.id, secondSession.id);
    await moveSessionToFolder(request, firstSession.id, firstFolder.id);
    await moveSessionToFolder(request, secondSession.id, secondFolder.id);

    try {
      await openNewFolderConflict(page, conflictingName, firstFolder.id);
      await page.getByTestId("option-rename").click();
      await page.getByTestId("input-rename-folder").fill(secondConflictingName);
      await page.getByTestId("button-confirm-conflict").click();

      await expect(page.getByTestId("dialog-folder-conflict")).toBeVisible();
      await expect(page.getByTestId("option-rename")).toBeVisible();
      await page.getByTestId("option-rename").click();
      await expect(page.getByTestId("input-rename-folder")).toHaveValue(secondConflictingName);
      const foldersAfterSecondConflict = await getFolders(request);
      expect(foldersAfterSecondConflict.filter((folder) =>
        folder.name === conflictingName || folder.name === secondConflictingName,
      )).toHaveLength(2);
      await expectSessionRemainsInFolder(request, firstSession.id, firstFolder.id);
      await expectSessionRemainsInFolder(request, secondSession.id, secondFolder.id);

      await page.getByTestId("input-rename-folder").fill(renamedName);
      await page.getByTestId("button-confirm-conflict").click();
      await expect(page.getByTestId("dialog-folder-conflict")).not.toBeVisible();

      await expect.poll(async () =>
        (await getFolders(request)).filter((folder) => folder.name === renamedName).length,
      ).toBe(1);
      const renamedFolder = (await getFolders(request)).find((folder) => folder.name === renamedName);
      expect(renamedFolder).toBeDefined();
      await expect(
        page.locator(`#folder-section-${renamedFolder!.id}`).locator("xpath=.."),
      ).toHaveAttribute("data-state", "open");
      await expectSessionRemainsInFolder(request, firstSession.id, firstFolder.id);
      await expectSessionRemainsInFolder(request, secondSession.id, secondFolder.id);
    } finally {
      const folders = await getFolders(request).catch(() => []);
      const folderIds = folders
        .filter((folder) => folder.name.includes(suffix))
        .map((folder) => folder.id);
      for (const folderId of folderIds.reverse()) {
        await permanentlyRemoveFolder(request, folderId).catch(() => {});
      }
    }
  });

  test("New Folder conflict auto-number creates a folder without moving existing sessions", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const conflictingName = `New Folder Number ${suffix}`;
    const numberedName = `${conflictingName} (1)`;
    const existingFolder = await createFolder(request, conflictingName);
    const session = await createSessionViaApi(request, `New Folder Number Session ${suffix}`);
    cleanupIds.push(session.id);
    await moveSessionToFolder(request, session.id, existingFolder.id);

    try {
      await openNewFolderConflict(page, conflictingName, existingFolder.id);
      await page.getByTestId("option-auto-number").click();
      await expect(page.getByTestId("option-auto-number")).toContainText(numberedName);
      await page.getByTestId("button-confirm-conflict").click();
      await expect(page.getByTestId("dialog-folder-conflict")).not.toBeVisible();

      await expect.poll(async () =>
        (await getFolders(request)).find((folder) => folder.name === numberedName)?.id,
      ).toBeDefined();
      const numberedFolder = (await getFolders(request)).find((folder) => folder.name === numberedName);
      expect(numberedFolder).toBeDefined();
      await expect(
        page.locator(`#folder-section-${numberedFolder!.id}`).locator("xpath=.."),
      ).toHaveAttribute("data-state", "open");
      await expectSessionRemainsInFolder(request, session.id, existingFolder.id);
    } finally {
      const folders = await getFolders(request).catch(() => []);
      const folderIds = folders
        .filter((folder) => folder.name === conflictingName || folder.name === numberedName)
        .map((folder) => folder.id);
      for (const folderId of folderIds.reverse()) {
        await permanentlyRemoveFolder(request, folderId).catch(() => {});
      }
    }
  });

  test("New Folder conflict auto-number skips multiple occupied suffixes", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const baseName = `New Folder Number Gaps ${suffix}`;
    const firstNumberedName = `${baseName} (1)`;
    const secondNumberedName = `${baseName} (2)`;
    const nextNumberedName = `${baseName} (3)`;
    const baseFolder = await createFolder(request, baseName);
    const firstNumberedFolder = await createFolder(request, firstNumberedName);
    const secondNumberedFolder = await createFolder(request, secondNumberedName);
    const baseSession = await createSessionViaApi(request, `New Folder Number Gaps Base ${suffix}`);
    const firstNumberedSession = await createSessionViaApi(request, `New Folder Number Gaps One ${suffix}`);
    const secondNumberedSession = await createSessionViaApi(request, `New Folder Number Gaps Two ${suffix}`);
    cleanupIds.push(baseSession.id, firstNumberedSession.id, secondNumberedSession.id);
    await moveSessionToFolder(request, baseSession.id, baseFolder.id);
    await moveSessionToFolder(request, firstNumberedSession.id, firstNumberedFolder.id);
    await moveSessionToFolder(request, secondNumberedSession.id, secondNumberedFolder.id);

    try {
      await openNewFolderConflict(page, baseName, baseFolder.id);
      await page.getByTestId("option-auto-number").click();
      await expect(page.getByTestId("option-auto-number")).toContainText(nextNumberedName);
      await page.getByTestId("button-confirm-conflict").click();
      await expect(page.getByTestId("dialog-folder-conflict")).not.toBeVisible();

      await expect.poll(async () =>
        (await getFolders(request)).filter((folder) => folder.name === nextNumberedName).length,
      ).toBe(1);
      const foldersAfterCreation = await getFolders(request);
      expect(foldersAfterCreation.filter((folder) =>
        [baseName, firstNumberedName, secondNumberedName, nextNumberedName].includes(folder.name),
      )).toHaveLength(4);
      const nextNumberedFolder = foldersAfterCreation.find((folder) => folder.name === nextNumberedName);
      expect(nextNumberedFolder).toBeDefined();
      await expect(
        page.locator(`#folder-section-${nextNumberedFolder!.id}`).locator("xpath=.."),
      ).toHaveAttribute("data-state", "open");
      await expectSessionRemainsInFolder(request, baseSession.id, baseFolder.id);
      await expectSessionRemainsInFolder(request, firstNumberedSession.id, firstNumberedFolder.id);
      await expectSessionRemainsInFolder(request, secondNumberedSession.id, secondNumberedFolder.id);
    } finally {
      const folders = await getFolders(request).catch(() => []);
      const folderIds = folders
        .filter((folder) => folder.name.includes(suffix))
        .map((folder) => folder.id);
      for (const folderId of folderIds.reverse()) {
        await permanentlyRemoveFolder(request, folderId).catch(() => {});
      }
    }
  });

  test("New Folder conflict merge opens existing folder without moving its sessions", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const conflictingName = `New Folder Merge ${suffix}`;
    const existingFolder = await createFolder(request, conflictingName);
    const session = await createSessionViaApi(request, `New Folder Merge Session ${suffix}`);
    cleanupIds.push(session.id);
    await moveSessionToFolder(request, session.id, existingFolder.id);

    try {
      await openNewFolderConflict(page, conflictingName, existingFolder.id);
      const destination = page.locator(`#folder-section-${existingFolder.id}`);
      await expect(destination.locator("xpath=..")).toHaveAttribute("data-state", "closed");
      await page.getByTestId("option-merge").click();
      await page.getByTestId("button-confirm-conflict").click();
      await expect(page.getByTestId("dialog-folder-conflict")).not.toBeVisible();

      await expect(destination.locator("xpath=..")).toHaveAttribute("data-state", "open");
      await expectSessionRemainsInFolder(request, session.id, existingFolder.id);
    } finally {
      await permanentlyRemoveFolder(request, existingFolder.id).catch(() => {});
    }
  });
});
