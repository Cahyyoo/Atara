"use client";

import { InlineNotice } from "@/core/components/ui/inline-notice";
import { withBasePath } from "@/core/lib/http/base-path";
import { PasteImportDone } from "@/modules/lab/components/assay/paste-import-done";
import { PasteImportInput } from "@/modules/lab/components/assay/paste-import-input";
import { PasteImportPreview } from "@/modules/lab/components/assay/paste-import-preview";
import { PasteImportSaveBar } from "@/modules/lab/components/assay/paste-import-save-bar";
import { usePasteImport } from "@/modules/lab/components/assay/use-paste-import";

/** The empty sheet, in the shape this screen reads back. */
function downloadTemplate() {
  window.location.href = withBasePath("/api/lab-records/template?shape=labCode");
}

/**
 * Entering results from a file -- the instrument's sheet, saved as Excel or
 * CSV. (Pasting from Excel has its own sheet: Tempel per Kode Lab.)
 *
 * Matched on the server against every sample, by Lab Code: the analysts who
 * enter results are not shown the Sample ID (ident-visibility.ts). The
 * old dialog matched only the twenty-five rows on screen, so a sheet covering
 * two shifts came back half "unknown".
 *
 * Nothing is written until the preview has been seen and Save pressed.
 */
export function PasteImport() {
  const {
    fileName,
    error,
    isChecking,
    isSaving,
    problemsOnly,
    setProblemsOnly,
    isDragging,
    setIsDragging,
    done,
    confirmOverwrite,
    setConfirmOverwrite,
    clear,
    readFile,
    handleDrop,
    summary,
    writes,
    canSave,
    save,
    rows,
    importAnother,
  } = usePasteImport();

  if (done !== null) {
    return <PasteImportDone count={done} onImportAnother={importAnother} />;
  }

  return (
    <div className="flex flex-col gap-4">
      <PasteImportInput
        fileName={fileName}
        isDragging={isDragging}
        isChecking={isChecking}
        onDraggingChange={setIsDragging}
        onDrop={handleDrop}
        onFile={readFile}
        onDownloadTemplate={downloadTemplate}
      />

      <InlineNotice tone="error">{error}</InlineNotice>

      {summary ? (
        <div className="flex flex-col gap-3">
          <PasteImportPreview
            summary={summary}
            rows={rows}
            problemsOnly={problemsOnly}
            onProblemsOnlyChange={setProblemsOnly}
          />
          <PasteImportSaveBar
            summary={summary}
            writes={writes}
            confirmOverwrite={confirmOverwrite}
            isSaving={isSaving}
            canSave={canSave}
            onCancelOverwrite={() => setConfirmOverwrite(false)}
            onSave={save}
            onClear={clear}
          />
        </div>
      ) : null}
    </div>
  );
}
