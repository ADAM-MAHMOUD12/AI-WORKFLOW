import multiprocessing
import importlib.util
import sys
import tempfile
import time
import unittest
from pathlib import Path

runtime_config_spec = importlib.util.spec_from_file_location(
    "runtime_config",
    Path(__file__).with_name("runtime-config.py"),
)
if runtime_config_spec is None or runtime_config_spec.loader is None:
    raise RuntimeError("Could not load the runtime configuration helper.")
runtime_config = importlib.util.module_from_spec(runtime_config_spec)
sys.modules[runtime_config_spec.name] = runtime_config
runtime_config_spec.loader.exec_module(runtime_config)
startup_port_lock = runtime_config.startup_port_lock


def record_port_lock_events(event_path: str, label: str) -> None:
    with startup_port_lock():
        with Path(event_path).open("a", encoding="utf-8") as events:
            events.write(f"start:{label}\n")
        time.sleep(0.2)
        with Path(event_path).open("a", encoding="utf-8") as events:
            events.write(f"end:{label}\n")


class RuntimeConfigTests(unittest.TestCase):
    def test_startup_port_lock_serializes_independent_launchers(self):
        context = multiprocessing.get_context("spawn")
        with tempfile.TemporaryDirectory() as temporary_directory:
            event_path = str(Path(temporary_directory) / "events.txt")
            processes = [
                context.Process(target=record_port_lock_events, args=(event_path, label))
                for label in ("first", "second")
            ]
            for process in processes:
                process.start()
            for process in processes:
                process.join(timeout=10)
                self.assertEqual(process.exitcode, 0)

            events = Path(event_path).read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(events), 4)
            self.assertEqual(events[0].removeprefix("start:"), events[1].removeprefix("end:"))
            self.assertEqual(events[2].removeprefix("start:"), events[3].removeprefix("end:"))
            self.assertNotEqual(events[0].split(":")[1], events[2].split(":")[1])


if __name__ == "__main__":
    unittest.main()
