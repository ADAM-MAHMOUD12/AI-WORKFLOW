import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).parent))

from mcp_connections import bounded_tool_result, validate_remote_endpoint


class McpEndpointTests(unittest.TestCase):
    def test_loopback_http_is_allowed_for_local_servers(self):
        self.assertEqual(
            validate_remote_endpoint("http://127.0.0.1:8000/mcp"),
            "http://127.0.0.1:8000/mcp",
        )

    def test_remote_http_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "must use HTTPS"):
            validate_remote_endpoint("http://example.com/mcp")

    def test_credentials_and_query_parameters_are_rejected(self):
        for endpoint in (
            "https://user:password@example.com/mcp",
            "https://example.com/mcp?token=secret",
        ):
            with self.subTest(endpoint=endpoint), self.assertRaisesRegex(ValueError, "Credentials"):
                validate_remote_endpoint(endpoint)

    def test_private_https_address_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "public IP"):
            validate_remote_endpoint("https://127.0.0.1/mcp")


class McpResultTests(unittest.TestCase):
    def test_tool_output_is_bounded(self):
        result = SimpleNamespace(
            content=[SimpleNamespace(type="text", text="x" * 25000)],
            structured_content={"large": "y" * 25000},
            is_error=False,
        )

        bounded = bounded_tool_result(result)

        self.assertEqual(len(bounded["content"][0]["text"]), 20000)
        self.assertTrue(bounded["structured_content"]["truncated"])
        self.assertEqual(len(bounded["structured_content"]["preview"]), 20000)


if __name__ == "__main__":
    unittest.main()
