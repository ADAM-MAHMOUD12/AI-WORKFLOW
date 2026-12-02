from __future__ import annotations

import time
from threading import Event, Lock
from typing import Any


_LOCK = Lock()
_DOWNLOADS: dict[str, dict[str, Any]] = {}
_CANCEL_EVENTS: dict[str, Event] = {}
_DOWNLOAD_PROCESSES: dict[str, Any] = {}
_RECENT_DOWNLOAD_SECONDS = 12
_ACTIVE_STATES = {"downloading", "extracting", "cancelling"}


class DownloadCancelled(Exception):
    pass


def begin_download(
    download_id: str,
    total_bytes: int | None,
    downloaded_bytes: int = 0,
    *,
    label: str | None = None,
) -> None:
    with _LOCK:
        _CANCEL_EVENTS[download_id] = Event()
        _DOWNLOAD_PROCESSES.pop(download_id, None)
        _DOWNLOADS[download_id] = {
            "id": download_id,
            "label": label or download_id,
            "detail": None,
            "state": "downloading",
            "stage": "downloading",
            "bytes_downloaded": max(0, downloaded_bytes),
            "bytes_total": max(0, total_bytes) if total_bytes is not None else None,
            "bytes_per_second": 0,
            "remaining_seconds": None,
            "error": None,
            "updated_at": time.monotonic(),
            "sample_at": time.monotonic(),
            "sample_bytes": max(0, downloaded_bytes),
        }


def register_download_process(download_id: str, process: Any) -> None:
    with _LOCK:
        progress = _DOWNLOADS.get(download_id)
        if not progress:
            return
        _DOWNLOAD_PROCESSES[download_id] = process
        cancelled = progress["state"] == "cancelling"
    if cancelled and process.poll() is None:
        process.terminate()


def unregister_download_process(download_id: str) -> None:
    with _LOCK:
        _DOWNLOAD_PROCESSES.pop(download_id, None)


def cancel_download(download_id: str) -> bool:
    with _LOCK:
        progress = _DOWNLOADS.get(download_id)
        if not progress or progress["state"] not in {"downloading", "extracting"}:
            return False
        progress["state"] = "cancelling"
        progress["updated_at"] = time.monotonic()
        cancellation = _CANCEL_EVENTS.get(download_id)
        if cancellation:
            cancellation.set()
        process = _DOWNLOAD_PROCESSES.get(download_id)
    if process and process.poll() is None:
        try:
            process.terminate()
        except OSError:
            if process.poll() is None:
                raise
    return True


def download_cancelled(download_id: str) -> bool:
    with _LOCK:
        cancellation = _CANCEL_EVENTS.get(download_id)
        return cancellation.is_set() if cancellation else False


def raise_if_download_cancelled(download_id: str) -> None:
    if download_cancelled(download_id):
        raise DownloadCancelled("Download was stopped by the user.")


def advance_download(download_id: str, byte_count: int) -> None:
    if byte_count <= 0:
        return
    with _LOCK:
        progress = _DOWNLOADS.get(download_id)
        if not progress or progress["state"] not in {"downloading", "extracting"}:
            return
        downloaded = progress["bytes_downloaded"] + byte_count
        total = progress["bytes_total"]
        progress["bytes_downloaded"] = min(downloaded, total) if total else downloaded
        _update_download_rate(progress, time.monotonic())


def set_download_progress(
    download_id: str,
    downloaded_bytes: int,
    total_bytes: int | None,
    *,
    detail: str | None = None,
    stage: str | None = None,
) -> None:
    with _LOCK:
        progress = _DOWNLOADS.get(download_id)
        if not progress or progress["state"] not in {"downloading", "extracting"}:
            return
        total = max(0, total_bytes) if total_bytes is not None else None
        downloaded = max(0, downloaded_bytes)
        progress["bytes_total"] = total
        progress["bytes_downloaded"] = min(downloaded, total) if total else downloaded
        if stage is not None and progress["stage"] != stage:
            progress["stage"] = stage
            progress["state"] = stage if stage in {"downloading", "extracting"} else progress["state"]
            progress["bytes_per_second"] = 0
            progress["remaining_seconds"] = None
            progress["sample_at"] = time.monotonic()
            progress["sample_bytes"] = progress["bytes_downloaded"]
        if detail is not None:
            progress["detail"] = detail
        _update_download_rate(progress, time.monotonic())


def finish_download(download_id: str, installed: bool, error: str | None = None) -> None:
    with _LOCK:
        progress = _DOWNLOADS.get(download_id)
        if not progress:
            return
        total = progress["bytes_total"]
        if progress["state"] == "cancelling":
            progress["state"] = "cancelled"
            progress["error"] = "تم الإيقاف؛ قد تبقى ملفات مؤقتة، وسيُعاد التحقق قبل البناء أو الرفع."
            progress["remaining_seconds"] = None
        elif installed:
            progress["state"] = "complete"
            progress["error"] = None
            if total:
                progress["bytes_downloaded"] = total
        else:
            progress["state"] = "error"
            progress["error"] = error or "لم يكتمل تنزيل النموذج والتحقق منه."
        progress["updated_at"] = time.monotonic()
        progress["sample_at"] = progress["updated_at"]
        _DOWNLOAD_PROCESSES.pop(download_id, None)


def download_status(download_id: str) -> dict[str, Any]:
    with _LOCK:
        progress = _DOWNLOADS.get(download_id)
        if not progress:
            return {
                "id": download_id,
                "label": download_id,
                "detail": None,
                "state": "idle",
                "stage": "downloading",
                "bytes_downloaded": 0,
                "bytes_total": None,
                "bytes_per_second": 0,
                "remaining_seconds": None,
                "error": None,
            }
        return dict(progress)


def active_downloads() -> list[dict[str, Any]]:
    now = time.monotonic()
    with _LOCK:
        expired = [
            download_id
            for download_id, progress in _DOWNLOADS.items()
            if progress["state"] not in _ACTIVE_STATES
            and now - progress["updated_at"] > _RECENT_DOWNLOAD_SECONDS
        ]
        for download_id in expired:
            del _DOWNLOADS[download_id]
            _CANCEL_EVENTS.pop(download_id, None)
            _DOWNLOAD_PROCESSES.pop(download_id, None)
        return [
            {
                key: value
                for key, value in progress.items()
                if key not in {"updated_at", "sample_at", "sample_bytes"}
            }
            for progress in sorted(
                _DOWNLOADS.values(),
                key=lambda item: item["updated_at"],
                reverse=True,
            )
        ]


def _update_download_rate(progress: dict[str, Any], now: float) -> None:
    sample_at = progress["sample_at"]
    elapsed = now - sample_at
    if elapsed >= 1:
        moved = max(0, progress["bytes_downloaded"] - progress["sample_bytes"])
        instant_rate = moved / elapsed
        previous_rate = progress["bytes_per_second"]
        progress["bytes_per_second"] = (
            instant_rate if previous_rate <= 0 else previous_rate * 0.65 + instant_rate * 0.35
        )
        progress["sample_at"] = now
        progress["sample_bytes"] = progress["bytes_downloaded"]
    rate = progress["bytes_per_second"]
    total = progress["bytes_total"]
    remaining = max(0, total - progress["bytes_downloaded"]) if total is not None else None
    progress["remaining_seconds"] = round(remaining / rate) if remaining is not None and rate > 0 else None
    progress["updated_at"] = now


def huggingface_tqdm_class(download_id: str):
    from tqdm.auto import tqdm

    class DownloadProgressBar(tqdm):
        def update(self, n: int = 1):
            raise_if_download_cancelled(download_id)
            result = super().update(n)
            advance_download(download_id, n)
            return result

    return DownloadProgressBar
