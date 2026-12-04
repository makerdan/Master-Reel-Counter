export const PDF_EXPORT_FAILURE_CODES = {
  PHOTO_UNAVAILABLE: "PHOTO_UNAVAILABLE",
  PDF_EXPORT_FAILED: "PDF_EXPORT_FAILED",
  PDF_EXPORT_BUSY: "PDF_EXPORT_BUSY",
  PDF_EXPORT_TOO_LARGE: "PDF_EXPORT_TOO_LARGE",
  PDF_EXPORT_STORAGE: "PDF_EXPORT_STORAGE",
  PDF_EXPORT_INTERRUPTED: "PDF_EXPORT_INTERRUPTED",
} as const;

export type PdfExportFailureCode =
  (typeof PDF_EXPORT_FAILURE_CODES)[keyof typeof PDF_EXPORT_FAILURE_CODES];

export type PdfExportFailure = {
  code: PdfExportFailureCode;
  message: string;
  photoId?: number;
};

const PDF_EXPORT_FAILURE_MESSAGES: Record<PdfExportFailureCode, string> = {
  PHOTO_UNAVAILABLE:
    "A linked photo could not be loaded. Replace or remove that photo, then try exporting again.",
  PDF_EXPORT_FAILED:
    "PDF export failed. Please try again. If the problem persists, contact support.",
  PDF_EXPORT_BUSY:
    "PDF exports are busy. Wait a moment, then try again.",
  PDF_EXPORT_TOO_LARGE:
    "This PDF exceeds the 20 GB maximum. Choose Standard Quality or export a smaller session.",
  PDF_EXPORT_STORAGE:
    "The PDF could not be saved for download. Please try exporting again.",
  PDF_EXPORT_INTERRUPTED:
    "PDF generation was interrupted. Please try exporting again.",
};

export function getPdfExportFailure(code: unknown, photoId?: unknown): PdfExportFailure {
  const safeCode = typeof code === "string" &&
    Object.hasOwn(PDF_EXPORT_FAILURE_MESSAGES, code)
    ? code as PdfExportFailureCode
    : PDF_EXPORT_FAILURE_CODES.PDF_EXPORT_FAILED;

  const safePhotoId = safeCode === PDF_EXPORT_FAILURE_CODES.PHOTO_UNAVAILABLE &&
    typeof photoId === "number" && Number.isSafeInteger(photoId) && photoId > 0
    ? photoId
    : undefined;
  const message = safePhotoId === undefined
    ? PDF_EXPORT_FAILURE_MESSAGES[safeCode]
    : `Could not load report photo ${safePhotoId}. Retry the export; if it still fails, replace or remove that photo before exporting.`;

  return {
    code: safeCode,
    message,
    ...(safePhotoId === undefined ? {} : { photoId: safePhotoId }),
  };
}
