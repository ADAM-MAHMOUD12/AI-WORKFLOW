from __future__ import annotations

import ipaddress
import json
import os
import socket
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator
from urllib.parse import urlparse

try:
    import httpx2
    from mcp import Client, StdioServerParameters
    from mcp.client.auth import OAuthClientProvider
    from mcp.client.auth.exceptions import OAuthFlowError, OAuthRegistrationError, OAuthTokenError
    from mcp.client.streamable_http import streamable_http_client
    from mcp.shared.auth import AuthorizationCodeResult, OAuthClientInformationFull, OAuthClientMetadata, OAuthToken
    from mcp.shared.exceptions import MCPError
except ImportError:
    httpx2 = None
    Client = None
    StdioServerParameters = None
    OAuthClientProvider = None
    OAuthFlowError = None
    OAuthRegistrationError = None
    OAuthTokenError = None
    streamable_http_client = None
    AuthorizationCodeResult = None
    OAuthClientInformationFull = None
    OAuthClientMetadata = None
    OAuthToken = None
    MCPError = None


class MCPConnectionError(Exception):
    pass


_CONNECTION_ERRORS: tuple[type[BaseException], ...] = (OSError, TimeoutError)
if isinstance(MCPError, type):
    _CONNECTION_ERRORS += (MCPError,)
for oauth_error in (OAuthFlowError, OAuthRegistrationError, OAuthTokenError):
    if isinstance(oauth_error, type):
        _CONNECTION_ERRORS += (oauth_error,)
if httpx2 is not None and isinstance(getattr(httpx2, "HTTPError", None), type):
    _CONNECTION_ERRORS += (httpx2.HTTPError,)


def validate_remote_endpoint(endpoint: str) -> str:
    parsed = urlparse(endpoint.strip())
    if parsed.scheme not in {"https", "http"} or not parsed.hostname:
        raise ValueError("MCP HTTP endpoints must use a valid HTTP or HTTPS URL.")
    if parsed.username or parsed.password or parsed.fragment or parsed.query:
        raise ValueError("Credentials, query parameters, and URL fragments are not allowed in an MCP endpoint; use encrypted headers.")
    is_local_http = False
    if parsed.scheme == "http":
        try:
            is_loopback = ipaddress.ip_address(parsed.hostname).is_loopback
        except ValueError:
            is_loopback = parsed.hostname.lower() == "localhost"
        if not is_loopback:
            raise ValueError("Remote MCP endpoints must use HTTPS. HTTP is allowed only for localhost.")
        if os.getenv("VERCEL") == "1" or os.getenv("TASKFLOW_ENV", "development").lower() == "production":
            raise ValueError("HTTP localhost MCP endpoints are available only in the desktop backend.")
        is_local_http = True
    if parsed.hostname.lower() != "localhost" and not is_local_http:
        try:
            addresses = {
                ipaddress.ip_address(result[4][0].split("%", 1)[0])
                for result in socket.getaddrinfo(parsed.hostname, parsed.port or 443, type=socket.SOCK_STREAM)
            }
        except (OSError, ValueError) as exc:
            raise ValueError("The MCP endpoint host could not be resolved.") from exc
        if not addresses or any(not address.is_global for address in addresses):
            raise ValueError("The MCP endpoint must resolve only to public IP addresses.")
    return endpoint.strip()


@asynccontextmanager
async def connect_mcp(config: dict[str, Any], auth_provider: Any | None = None) -> AsyncIterator[Any]:
    if Client is None or StdioServerParameters is None:
        raise RuntimeError("The MCP SDK requires Python 3.11 or newer.")
    try:
        if config["transport"] == "stdio":
            if os.getenv("VERCEL") == "1" or os.getenv("TASKFLOW_ENV", "development").lower() == "production":
                raise RuntimeError("Local stdio MCP servers are available only in the desktop backend.")
            server = StdioServerParameters(
                command=config["command"],
                args=config["args"],
                env=config["env"] or None,
            )
            async with Client(server) as client:
                yield client
            return

        endpoint = validate_remote_endpoint(config["endpoint"])
        if httpx2 is None or streamable_http_client is None:
            raise RuntimeError("The MCP SDK HTTP transport is unavailable.")
        timeout = httpx2.Timeout(30.0, read=90.0)
        async with httpx2.AsyncClient(headers=config["headers"], timeout=timeout, auth=auth_provider) as http_client:
            transport = streamable_http_client(endpoint, http_client=http_client)
            async with Client(transport) as client:
                yield client
    except _CONNECTION_ERRORS as exc:
        raise MCPConnectionError(str(exc)[:1000] or "The MCP connection failed.") from exc


def public_tool(tool: Any) -> dict[str, Any]:
    schema = tool.input_schema if isinstance(tool.input_schema, dict) else {}
    if len(json.dumps(schema, ensure_ascii=False)) > 4_000:
        schema = {}
    return {
        "name": str(tool.name)[:200],
        "title": str(tool.title or tool.name)[:200],
        "description": str(tool.description or "")[:1_000],
        "input_schema": schema,
    }


def bounded_tool_result(result: Any, limit: int = 20_000) -> dict[str, Any]:
    blocks: list[dict[str, str]] = []
    remaining = limit
    for block in result.content:
        if remaining <= 0:
            break
        if getattr(block, "type", None) == "text" and isinstance(getattr(block, "text", None), str):
            text = block.text[:remaining]
            blocks.append({"type": "text", "text": text})
            remaining -= len(text)
        else:
            blocks.append({"type": str(getattr(block, "type", "unknown"))})

    structured = result.structured_content
    if structured is not None:
        serialized = str(structured)
        if len(serialized) > limit:
            structured = {"truncated": True, "preview": serialized[:limit]}
    return {
        "is_error": bool(result.is_error),
        "content": blocks,
        "structured_content": structured,
    }
