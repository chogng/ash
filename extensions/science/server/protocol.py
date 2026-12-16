"""Small synchronous MCP stdio adapter for the two Science processes."""

import json
import sys
from pathlib import Path

PACKAGE_VERSION = json.loads((Path(__file__).resolve().parents[1] / "package.json").read_bytes())["version"]
VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
MAX_REQUEST = 32768


def tool(name, description, fields, required, *, writes=False, online=False):
    return {
        "name": name, "description": description,
        "inputSchema": {
            "type": "object", "properties": fields, "required": required,
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": not writes, "destructiveHint": False,
            "openWorldHint": online,
        },
        "_meta": {"ash/toolNamespace": "science"},
    }


def handle(message, server, tools, invoke):
    reply = {"jsonrpc": "2.0", "id": None}

    def error(code, text):
        return {**reply, "error": {"code": code, "message": text}}

    if (not isinstance(message, dict) or message.get("jsonrpc") != "2.0"
            or not isinstance(message.get("method"), str)):
        return error(-32600, "Invalid request")
    if "id" not in message:
        return None
    if type(message["id"]) not in (str, int):
        return error(-32600, "Invalid request ID")
    reply["id"] = message["id"]
    method, params = message["method"], message.get("params", {})
    if not isinstance(params, dict):
        return error(-32602, "Invalid parameters")
    if method == "initialize":
        version = params.get("protocolVersion")
        result = {
            "protocolVersion": version if version in VERSIONS else VERSIONS[0],
            "serverInfo": {"name": server, "version": PACKAGE_VERSION},
            "capabilities": {"tools": {}},
        }
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": tools}
    elif method == "tools/call":
        name, args = params.get("name"), params.get("arguments", {})
        spec = next((t["inputSchema"] for t in tools if name == t["name"]), None)
        if not spec:
            return error(-32602, "Unknown tool")
        try:
            if (not isinstance(args, dict) or args.keys() - spec["properties"].keys()
                    or not set(spec["required"]).issubset(args)):
                raise ValueError("Check required and allowed arguments.")
            for key, value in args.items():
                field = spec["properties"][key]
                if field["type"] == "integer":
                    if type(value) is not int or not field["minimum"] <= value <= field["maximum"]:
                        raise ValueError(f"Invalid {key}.")
                elif (not isinstance(value, str) or not value.strip()
                      or len(value) > field["maxLength"] or not value.isprintable()
                      or ("enum" in field and value not in field["enum"])):
                    raise ValueError(f"Invalid {key}.")
            text = json.dumps(invoke(name, args), ensure_ascii=False, allow_nan=False)
            failed = False
        except (ValueError, ArithmeticError) as exc:
            text, failed = str(exc), True
        except OSError:
            text, failed = "Cannot access the selected resource. Check permissions and availability.", True
        result = {"isError": failed, "content": [{"type": "text", "text": text}]}
    else:
        return error(-32601, "Method not found")
    return {**reply, "result": result}


def serve(server, tools, invoke):
    stream = sys.stdin.buffer
    while line := stream.readline(MAX_REQUEST + 1):
        try:
            if len(line) > MAX_REQUEST:
                while line and not line.endswith(b"\n"):
                    line = stream.readline(MAX_REQUEST + 1)
                raise ValueError
            response = handle(json.loads(line.decode("utf-8")), server, tools, invoke)
        except (ValueError, RecursionError):
            response = {"jsonrpc": "2.0", "id": None,
                        "error": {"code": -32700, "message": "Invalid or oversized request"}}
        if response is not None:
            print(json.dumps(response), flush=True)
