import { AlertCircle, CheckCircle2, LoaderCircle, OctagonX } from "lucide-react";
import { formatDownloadBytes, formatRemainingTime, type ModelDownloadStatus } from "./modelDownloads";
import "./ModelDownloadProgress.css";
import { translate, useLanguage } from "./localization";

export default function ModelDownloadProgress({
  progress,
  label,
  onCancel,
  cancelling = false,
}: {
  progress: ModelDownloadStatus | null;
  label: string;
  onCancel?: () => void;
  cancelling?: boolean;
}) {
  const language = useLanguage();
  if (!progress || progress.state === "idle") return null;
  const total = progress.bytes_total;
  const downloaded = progress.bytes_downloaded;
  const percent = total && total > 0
    ? Math.max(0, Math.min(100, Math.round(downloaded / total * 100)))
    : null;
  const isActive = progress.state === "downloading" || progress.state === "extracting";
  const isExtracting = isActive && progress.stage === "extracting";
  const stateLabel = progress.state === "complete"
    ? translate("اكتمل التنزيل", language)
    : progress.state === "cancelled"
      ? translate("تم إيقاف التنزيل", language)
      : progress.state === "cancelling"
        ? translate("جارٍ إيقاف التنزيل...", language)
    : progress.state === "error"
      ? progress.error ?? translate("تعذّر التنزيل", language)
      : isExtracting
        ? translate("جارٍ فك الملفات", language)
        : translate("جارٍ التنزيل", language);

  return (
    <div className={`model-download-progress state-${progress.state}`} role="group" aria-label={label} aria-live="polite">
      <div className="model-download-progress-heading">
        {progress.state === "complete"
          ? <CheckCircle2 size={16} aria-hidden="true" />
          : progress.state === "cancelled"
            ? <OctagonX size={16} aria-hidden="true" />
          : progress.state === "error"
            ? <AlertCircle size={16} aria-hidden="true" />
            : <LoaderCircle size={16} className="model-download-spinner" aria-hidden="true" />}
        <strong>{label}</strong>
        {percent !== null && <span>{percent}%</span>}
        {onCancel && isActive && (
          <button
            className="model-download-cancel"
            type="button"
            onClick={onCancel}
            disabled={cancelling || progress.state === "cancelling"}
            aria-label={translate("إيقاف التنزيل", language)}
            title={translate("إيقاف التنزيل", language)}
          >
            {cancelling || progress.state === "cancelling"
              ? <LoaderCircle className="model-download-spinner" size={14} aria-hidden="true" />
              : <OctagonX size={14} aria-hidden="true" />}
          </button>
        )}
      </div>
      <div
        className={`model-download-progress-track${percent === null && isActive ? " is-indeterminate" : ""}`}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        aria-valuetext={total ? `${formatDownloadBytes(downloaded)} من ${formatDownloadBytes(total)}` : stateLabel}
      >
        <span style={{ width: `${percent ?? 0}%` }} />
      </div>
      <div className="model-download-progress-detail">
        {progress.state === "error" || progress.state === "cancelled"
          ? <span className="model-download-error">{stateLabel}</span>
          : <>
            <span>{isExtracting
              ? `${translate("فك الملفات", language)}${total
                ? `: ${formatDownloadBytes(downloaded)} / ${formatDownloadBytes(total)} · ${translate("المتبقي", language)} ${formatDownloadBytes(Math.max(0, total - downloaded))} (${translate("تقديري", language)})`
                : downloaded > 0 ? ` · ${formatDownloadBytes(downloaded)} ${translate("تم فكها", language)}` : ""}`
              : total
                ? `${formatDownloadBytes(downloaded)} / ${formatDownloadBytes(total)} · ${translate("المتبقي", language)} ${formatDownloadBytes(Math.max(0, total - downloaded))}`
                : `${stateLabel}${downloaded > 0 ? ` · ${translate("تم تنزيل", language)} ${formatDownloadBytes(downloaded)}` : ""}`}</span>
            {isActive && progress.remaining_seconds !== null && progress.remaining_seconds !== undefined &&
              progress.remaining_seconds >= 0 && (
                <span>{translate("الوقت المتبقي", language)}: {formatRemainingTime(progress.remaining_seconds)}{isExtracting ? ` (${translate("تقديري", language)})` : ""}</span>
              )}
            {progress.detail && <span className="model-download-progress-item" title={progress.detail}>{progress.detail}</span>}
          </>}
      </div>
    </div>
  );
}
