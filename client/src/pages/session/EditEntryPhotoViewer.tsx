import ZoomablePinPhotoViewer, {
  PIN_HIGHLIGHT_DURATION_MS,
} from "./ZoomablePinPhotoViewer";

export const EDIT_ENTRY_PIN_HIGHLIGHT_DURATION_MS = PIN_HIGHLIGHT_DURATION_MS;

export interface EditEntryPhotoViewerProps {
  entryId: number;
  photoUrl: string;
  pin?: { xPercent: number; yPercent: number } | null;
}

export default function EditEntryPhotoViewer({
  entryId,
  photoUrl,
  pin,
}: EditEntryPhotoViewerProps) {
  return (
    <ZoomablePinPhotoViewer
      resetKey={entryId}
      photoUrl={photoUrl}
      alt="Entry photo"
      pin={pin}
      highlightDurationMs={EDIT_ENTRY_PIN_HIGHLIGHT_DURATION_MS}
      wrapperClassName="mx-4 mb-2 shrink-0"
      viewportClassName="min-h-[120px] max-h-[36vh] border-border/50 bg-black/90"
      imageGroupClassName="max-h-[36vh]"
      imageClassName="max-h-[36vh]"
      testIds={{
        viewport: "edit-entry-photo-viewport",
        transform: "edit-entry-photo-transform",
        image: "img-edit-entry-photo",
        pinHighlight: `pin-highlight-edit-${entryId}`,
        zoomOut: "button-edit-photo-zoom-out",
        zoomLabel: "text-edit-photo-zoom",
        zoomIn: "button-edit-photo-zoom-in",
        zoomReset: "button-edit-photo-zoom-reset",
      }}
    />
  );
}
