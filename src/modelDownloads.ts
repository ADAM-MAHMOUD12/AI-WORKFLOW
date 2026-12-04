import { API_BASE, apiFetch } from "./api";

export type ModelDownloadStatus = {
  id: string;
  label?: string;
  detail?: string | null;
  stage?: "downloading" | "extracting";
  state: "idle" | "downloading" | "extracting" | "cancelling" | "complete" | "cancelled" | "error";
  bytes_downloaded: number;
  bytes_total: number | null;
  bytes_per_second?: number;
  remaining_seconds?: number | null;
  error: string | null;
};

function isModelDownloadStatus(value: unknown): value is ModelDownloadStatus {
  return typeof value === "object" && value !== null &&
    "id" in value && typeof value.id === "string" &&
    "state" in value && ["idle", "downloading", "extracting", "cancelling", "complete", "cancelled", "error"].includes(String(value.state)) &&
    (!("label" in value) || typeof value.label === "string") &&
    (!("detail" in value) || value.detail === null || typeof value.detail === "string") &&
    (!("stage" in value) || value.stage === "downloading" || value.stage === "extracting") &&
    "bytes_downloaded" in value && typeof value.bytes_downloaded === "number" &&
    "bytes_total" in value && (value.bytes_total === null || typeof value.bytes_total === "number") &&
    (!("bytes_per_second" in value) || typeof value.bytes_per_second === "number") &&
    (!("remaining_seconds" in value) || value.remaining_seconds === null || typeof value.remaining_seconds === "number") &&
    "error" in value && (value.error === null || typeof value.error === "string");
}

async function readDownloadStatus(id: string): Promise<ModelDownloadStatus> {
  const response = await apiFetch(`${API_BASE}/api/downloads/${encodeURIComponent(id)}`);
  const value: unknown = await response.json();
  if (!response.ok || !isModelDownloadStatus(value)) {
    throw new Error("تعذّر قراءة تقدّم تنزيل النموذج.");
  }
  return value;
}

export async function runTrackedDownload<T>(
  id: string,
  action: () => Promise<T>,
  onProgress: (progress: ModelDownloadStatus) => void,
): Promise<T> {
  let settled = false;
  let outcome: { ok: true; value: T } | { ok: false; error: unknown } | null = null;
  const operation = action().then(
    (value) => {
      outcome = { ok: true, value };
      settled = true;
    },
    (reason: unknown) => {
      outcome = { ok: false, error: reason };
      settled = true;
    },
  );

  while (!settled) {
    try {
      onProgress(await readDownloadStatus(id));
    } catch (reason) {
      onProgress({
        id,
        state: "error",
        bytes_downloaded: 0,
        bytes_total: null,
        error: reason instanceof Error ? reason.message : "تعذّر تحديث مؤشر التنزيل.",
      });
    }
    if (!settled) await new Promise((resolve) => window.setTimeout(resolve, 500));
  }
  await operation;
  if (!outcome) throw new Error("انتهى تنزيل النموذج دون نتيجة.");
  if (outcome.ok === false) throw outcome.error;
  onProgress(await readDownloadStatus(id));
  return outcome.value;
}

export async function readActiveDownloads(): Promise<ModelDownloadStatus[]> {
  const response = await apiFetch(`${API_BASE}/api/downloads`);
  const value: unknown = await response.json();
  if (!response.ok || !value || typeof value !== "object" || !("downloads" in value) ||
    !Array.isArray(value.downloads) || !value.downloads.every(isModelDownloadStatus)) {
    throw new Error("تعذّر قراءة قائمة التنزيلات الجارية.");
  }
  return value.downloads;
}

export async function cancelDownload(id: string): Promise<void> {
  const response = await apiFetch(`${API_BASE}/api/downloads/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
  });
  if (response.ok) return;
  const value: unknown = await response.json();
  const detail = value && typeof value === "object" && "detail" in value &&
    typeof value.detail === "string" ? value.detail : "تعذّر إيقاف التنزيل.";
  throw new Error(detail);
}

export function formatDownloadBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatRemainingTime(seconds: number): string {
  const remaining = Math.max(0, Math.ceil(seconds));
  if (remaining < 60) return `${remaining} ثانية`;
  const minutes = Math.ceil(remaining / 60);
  if (minutes < 60) return `${minutes} دقيقة`;
  const hours = Math.floor(minutes / 60);
  const extraMinutes = minutes % 60;
  return extraMinutes ? `${hours} ساعة و${extraMinutes} دقيقة` : `${hours} ساعة`;
}
