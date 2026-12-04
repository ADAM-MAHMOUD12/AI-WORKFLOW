import argparse
import json
import re
import urllib.request


def fetch_json(url: str) -> object:
    with urllib.request.urlopen(url, timeout=3) as response:
        return json.load(response)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("frontend_url")
    parser.add_argument("api_port", type=int)
    parser.add_argument("frontend_port", type=int)
    args = parser.parse_args()
    base_url = args.frontend_url.rstrip("/")

    with urllib.request.urlopen(base_url, timeout=3) as response:
        html = response.read().decode("utf-8")
    if '/taskflow-runtime.js' not in html:
        raise RuntimeError("The served frontend is missing its runtime API configuration.")

    with urllib.request.urlopen(f"{base_url}/taskflow-runtime.js", timeout=3) as response:
        runtime_script = response.read().decode("utf-8")
        runtime_header = response.headers.get("Cache-Control", "")
    match = re.fullmatch(
        r"window\.TASKFLOW_PORTS=Object\.freeze\((\{.*\})\);\s*",
        runtime_script,
    )
    if not match:
        raise RuntimeError("The frontend returned an invalid runtime API configuration.")
    ports = json.loads(match.group(1))
    if ports.get("api") != args.api_port or ports.get("frontend") != args.frontend_port:
        raise RuntimeError("The frontend runtime configuration does not match this launcher.")
    if "no-store" not in runtime_header.lower():
        raise RuntimeError("The frontend runtime API configuration is cacheable.")

    health = fetch_json(f"http://127.0.0.1:{args.api_port}/health")
    if not isinstance(health, dict) or health.get("service") != "AI TaskFlow Backend" or health.get("status") != "ok":
        raise RuntimeError("The selected API port is not serving a healthy AI TaskFlow backend.")


if __name__ == "__main__":
    main()
