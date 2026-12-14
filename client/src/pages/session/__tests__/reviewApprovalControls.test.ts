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
      blockedByFlaggedReview: false,
      onApprove: () => {},
    }),
    React.createElement(ReviewApprovalNotice, {
      blockedByFlaggedPin: true,
      blockedByFlaggedReview: false,
    }),
  ));

  assert.match(markup, /<button[^>]*disabled(?:="")?[^>]*aria-describedby="text-approve-blocked"/);
  assert.match(markup, /Un-flag the linked pin before approving this reel\./);
});

test("an unflagged entry keeps Approve enabled and hides the blocking explanation", () => {
  const markup = renderToStaticMarkup(React.createElement("div", null,
    React.createElement(ReviewApprovalButton, {
      pending: false,
      blockedByFlaggedPin: false,
      blockedByFlaggedReview: false,
      onApprove: () => {},
    }),
    React.createElement(ReviewApprovalNotice, {
      blockedByFlaggedPin: false,
      blockedByFlaggedReview: false,
    }),
  ));

  const approveButton = markup.match(/<button\b[^>]*data-testid="button-approve"[^>]*>/)?.[0];
  assert.ok(approveButton, "Approve button should render");
  assert.doesNotMatch(approveButton, /\sdisabled(?:=|\s|>)/);
  assert.doesNotMatch(markup, /text-approve-blocked|Un-flag the linked pin/);
});

test("a review-flagged entry renders a disabled Approve control and explanation", () => {
  const markup = renderToStaticMarkup(React.createElement("div", null,
    React.createElement(ReviewApprovalButton, {
      pending: false,
      blockedByFlaggedPin: false,
      blockedByFlaggedReview: true,
      onApprove: () => {},
    }),
    React.createElement(ReviewApprovalNotice, {
      blockedByFlaggedPin: false,
      blockedByFlaggedReview: true,
    }),
  ));

  assert.match(markup, /<button[^>]*disabled(?:="")?[^>]*aria-describedby="text-approve-review-blocked"/);
  assert.match(markup, /Un-flag this reel before approving it\./);
});
