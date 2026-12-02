from __future__ import annotations

import unittest

from download_progress import (
    advance_download,
    active_downloads,
    begin_download,
    cancel_download,
    download_status,
    finish_download,
    huggingface_tqdm_class,
    register_download_process,
    set_download_progress,
)


class DownloadProgressTests(unittest.TestCase):
    def test_reports_transferred_and_remaining_bytes(self):
        begin_download("test-download-progress", 100, 10)
        advance_download("test-download-progress", 35)

        status = download_status("test-download-progress")
        self.assertEqual(status["state"], "downloading")
        self.assertEqual(status["bytes_downloaded"], 45)
        self.assertEqual(status["bytes_total"], 100)

    def test_caps_hugging_face_transfer_progress_at_known_total(self):
        begin_download("test-download-tqdm", 10)
        progress_class = huggingface_tqdm_class("test-download-tqdm")
        with progress_class(total=10, disable=True) as progress:
            progress.update(12)

        status = download_status("test-download-tqdm")
        self.assertEqual(status["bytes_downloaded"], 10)

    def test_marks_failed_download_without_claiming_completion(self):
        begin_download("test-download-failure", 80)
        advance_download("test-download-failure", 24)
        finish_download("test-download-failure", False, "connection lost")

        status = download_status("test-download-failure")
        self.assertEqual(status["state"], "error")
        self.assertEqual(status["bytes_downloaded"], 24)
        self.assertEqual(status["error"], "connection lost")

    def test_lists_active_downloads_with_labels_and_item_details(self):
        begin_download("test-download-list", None, label="تنزيل منصة ESP32")
        set_download_progress(
            "test-download-list",
            1024,
            4096,
            detail="esp32-arduino-libs.zip",
        )

        status = next(item for item in active_downloads() if item["id"] == "test-download-list")
        self.assertEqual(status["label"], "تنزيل منصة ESP32")
        self.assertEqual(status["detail"], "esp32-arduino-libs.zip")
        self.assertEqual(status["bytes_downloaded"], 1024)
        self.assertEqual(status["bytes_total"], 4096)

    def test_reports_extraction_stage_and_remaining_bytes(self):
        begin_download("test-download-extracting", None)
        set_download_progress(
            "test-download-extracting",
            1024,
            4096,
            detail="toolchain · 8 files",
            stage="extracting",
        )

        status = download_status("test-download-extracting")
        self.assertEqual(status["stage"], "extracting")
        self.assertEqual(status["bytes_downloaded"], 1024)
        self.assertEqual(status["bytes_total"], 4096)
        self.assertEqual(status["detail"], "toolchain · 8 files")

    def test_cancelling_download_terminates_registered_process_and_stays_visible(self):
        class FakeProcess:
            terminated = False

            def poll(self):
                return None

            def terminate(self):
                self.terminated = True

        process = FakeProcess()
        begin_download("test-download-cancel", 100)
        register_download_process("test-download-cancel", process)

        self.assertTrue(cancel_download("test-download-cancel"))
        self.assertTrue(process.terminated)
        self.assertEqual(download_status("test-download-cancel")["state"], "cancelling")
        self.assertIn(
            "test-download-cancel",
            {item["id"] for item in active_downloads()},
        )

        finish_download("test-download-cancel", False)
        self.assertEqual(download_status("test-download-cancel")["state"], "cancelled")
        self.assertEqual(download_status("test-download-cancel")["bytes_downloaded"], 0)


if __name__ == "__main__":
    unittest.main()
