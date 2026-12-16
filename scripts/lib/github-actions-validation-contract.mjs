/**
 * PostgreSQL compatibility contract for the GitHub Actions validation harness.
 *
 * Keep this value aligned with the service image in
 * .github/workflows/validation.yml. The workflow contract test intentionally
 * fails when the image drifts from this supported test-harness version.
 */
export const SUPPORTED_POSTGRES_MAJOR_VERSION = 16;
export const SUPPORTED_POSTGRES_IMAGE = `postgres:${SUPPORTED_POSTGRES_MAJOR_VERSION}`;

export const SYNTHETIC_CI_CLERK_FRONTEND_API_HOST = "github-actions-validation.example.invalid";
export const SYNTHETIC_CI_CLERK_PUBLISHABLE_KEY =
  `pk_test_${Buffer.from(`${SYNTHETIC_CI_CLERK_FRONTEND_API_HOST}$`, "utf8").toString("base64")}`;
export const SYNTHETIC_CI_CLERK_SECRET_KEY = "sk_test_github_actions_validation_not_production";

export function parseSyntheticClerkPublishableKey(value) {
  if (typeof value !== "string" || !value.startsWith("pk_test_")) {
    throw new Error("synthetic CI Clerk publishable key must start with pk_test_");
  }
  const encoded = value.slice("pk_test_".length);
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  if (!decoded.endsWith("$") || decoded.length < 2) {
    throw new Error("synthetic CI Clerk publishable key payload must end with '$'");
  }
  const frontendApi = decoded.slice(0, -1);
  if (!frontendApi.endsWith(".example.invalid")) {
    throw new Error(
      `synthetic CI Clerk publishable key must target an .example.invalid host, got ${frontendApi}`,
    );
  }
  return { instanceType: "development", frontendApi };
}

export function postgresMajorVersion(serverVersionNum) {
  const numericVersion = Number(serverVersionNum);
  if (!Number.isInteger(numericVersion) || numericVersion < 10_000) {
    throw new Error(`invalid PostgreSQL server_version_num: ${serverVersionNum}`);
  }
  return Math.floor(numericVersion / 10_000);
}