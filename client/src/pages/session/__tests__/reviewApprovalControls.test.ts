import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewApprovalButton, ReviewApprovalNotice } from "../ReviewApprovalControls";

test("a pin-flagged entry renders a disabled Approve control and explanation", () => {
  const markup = renderToStaticMarkup(React.createElement("div", null,
    React.createElement(ReviewApprovalButton, {
      pending: false,
      blockedByFlaggedPin: true,
      onApprove: () => {},
    }),
    React.createElement(ReviewApprovalNotice, { blockedByFlaggedPin: true }),
  ));

  assert.match(markup, /<button[^>]*disabled(?:="")?[^>]*aria-describedby="text-approve-blocked"/);
  assert.match(markup, /Un-flag the linked pin before approving this reel\./);
});

test("an unflagged entry keeps Approve enabled and hides the blocking explanation", () => {
  const markup = renderToStaticMarkup(React.createElement("div", null,
    React.createElement(ReviewApprovalButton, {
      pending: false,
      blockedByFlaggedPin: false,
      onApprove: () => {},
    }),
    React.createElement(ReviewApprovalNotice, { blockedByFlaggedPin: false }),
  ));

  const approveButton = markup.match(/<button\b[^>]*data-testid="button-approve"[^>]*>/)?.[0];
  assert.ok(approveButton, "Approve button should render");
  assert.doesNotMatch(approveButton, /\sdisabled(?:=|\s|>)/);
  assert.doesNotMatch(markup, /text-approve-blocked|Un-flag the linked pin/);
});
