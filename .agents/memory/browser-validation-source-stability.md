---
name: Browser validation source stability
description: Keep isolated browser-test output from changing the workspace snapshot during a bound validation run.
---

Bound validation compares the workspace state before and after a run. Browser-generated files written under the repository can make an otherwise completed run incomplete, even when the application tests pass.

**Why:** A browser-owned server wrote a profile image into the project upload directory during a full run, changing the source fingerprint. Deleting the file based only on its timestamp would risk removing user data.

**How to apply:** Route isolated browser-test storage to a unique directory outside the workspace. Remove that directory only after the supervised server process group is confirmed stopped. Leave pre-existing workspace uploads untouched.
