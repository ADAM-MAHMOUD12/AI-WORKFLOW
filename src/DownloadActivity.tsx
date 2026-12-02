import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { cancelDownload, readActiveDownloads, type ModelDownloadStatus } from "./modelDownloads";
import ModelDownloadProgress from "./ModelDownloadProgress";
import "./DownloadActivity.css";

export default function DownloadActivity() {
  const [downloads, setDownloads] = useState<ModelDownloadStatus[]>([]);
  const [error, setError] = useState("");
  const requestInFlight = useRef(false);
  const [cancellingIds, setCancellingIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let active = true;
    async function refresh() {
      if (requestInFlight.current) return;
      requestInFlight.current = true;
      try {
        const current = await readActiveDownloads();
        if (active) {
          setDownloads(current);
          setError("");
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "تعذّر تحديث مؤشر التنزيل.");
      } finally {
        requestInFlight.current = false;
      }
    }

    void refresh();
    const timer = window.setInterval(() => void refresh(), 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  if (!downloads.length && !error) return null;

  return (
    <aside className="download-activity" aria-label="حالة التنزيلات" aria-live="polite">
      <div className="download-activity-heading">
        <Download size={16} aria-hidden="true" />
        <strong>التنزيلات الجارية</strong>
        {downloads.length > 0 && <span>{downloads.filter((item) =>
          item.state === "downloading" || item.state === "extracting" || item.state === "cancelling").length}</span>}
      </div>
      {error && <p className="download-activity-error" role="status">{error}</p>}
      {downloads.map((download) => (
        <ModelDownloadProgress
          key={download.id}
          progress={download}
          label={download.label || download.id}
          onCancel={download.state === "downloading" || download.state === "extracting"
            ? () => {
              if (cancellingIds.has(download.id)) return;
              setCancellingIds((current) => new Set(current).add(download.id));
              void cancelDownload(download.id).then(() => readActiveDownloads()).then(setDownloads).catch((reason: unknown) => {
                setCancellingIds((current) => {
                  const next = new Set(current);
                  next.delete(download.id);
                  return next;
                });
                setError(reason instanceof Error ? reason.message : "تعذّر إيقاف التنزيل.");
              });
            }
            : undefined}
          cancelling={cancellingIds.has(download.id)}
        />
      ))}
    </aside>
  );
}
