"""Run the shipped Science tools using only the standard library. No network needed."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from xml.etree import ElementTree

PACKAGE = Path(__file__).resolve().parents[1]
MANIFEST = json.loads((PACKAGE / "package.json").read_bytes())
SERVERS = MANIFEST["ashAgentPlugin"]["mcpServers"]
sys.dont_write_bytecode = True
sys.path.insert(0, str(PACKAGE / "server"))
import literature


def request(method, **params):
    return {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}


def rpc(server, *messages):
    assert server in SERVERS
    payload = "".join((m if isinstance(m, str) else json.dumps(m)) + "\n" for m in messages)
    result = subprocess.run([sys.executable, "-I", "-B", PACKAGE / "server" / (server + ".py")],
                            input=payload, capture_output=True, text=True, check=True, timeout=15)
    return [json.loads(line) for line in result.stdout.splitlines()]


def call(name, server="science", error=False, **args):
    result = rpc(server, request("tools/call", name=name, arguments=args))[0]["result"]
    text = result["content"][0]["text"]
    if result["isError"] != error:
        raise AssertionError(text)
    return text if error else json.loads(text)


class Science(unittest.TestCase):
    def test_agent_window_only(self):
        self.assertEqual(MANIFEST["ashUiTargets"], ["agents"])

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.file = Path(self.temp.name) / "data.csv"
        self.file.write_bytes(b"\xef\xbb\xbfx,y,site\r\n1,6,A\r\n2,4,B\r\n3,2,A\r\n4,,B\r\n5,nan,C\r\n,8,A\r\n")
        self.args = {"path": str(self.file)}

    def inspect(self):
        return call("inspect_dataset", **self.args)

    def report(self, **kwargs):
        return call("create_report", expected_sha256=self.inspect()["sha256"], y="y", **self.args, **kwargs)

    def test_discovery(self):
        for name, names in [("science", {"inspect_dataset", "create_report", "create_3d_plot", "verify_report"}),
                            ("literature", {"search_papers", "lookup_doi"})]:
            self.assertIn(name, SERVERS)
            init, listed = rpc(name, request("initialize", protocolVersion="2025-06-18"),
                               {"jsonrpc": "2.0", "method": "notifications/initialized"}, request("tools/list"))
            self.assertEqual(init["result"]["protocolVersion"], "2025-06-18")
            self.assertEqual(init["result"]["serverInfo"]["version"], MANIFEST["version"])
            tools = listed["result"]["tools"]
            self.assertEqual({t["name"] for t in tools}, names)
            for t in tools:
                self.assertEqual(t["annotations"]["openWorldHint"], name == "literature")
                self.assertEqual(t["annotations"]["readOnlyHint"], t["name"] not in {"create_report", "create_3d_plot"})

    def test_3d_reproduction(self):
        self.file.write_text('x,y,</script>\n1,3,7\n2,4,7\n3,,8\n4,NA,6\n')
        params = dict(**self.args, expected_sha256=self.inspect()["sha256"], x="x", y="y", language="zh-CN")
        call("create_3d_plot", error=True, z="x", **params)
        call("create_3d_plot", error=True, z="z", **params)
        result = call("create_3d_plot", z="</script>", **params)
        self.assertEqual(result["ranges"], [[1, 2], [3, 4], [7, 7]])
        self.assertEqual(result["excluded"], {"blank": 1, "non_numeric_or_non_finite": 1})
        self.assertEqual(result["plotted"], 2)
        html = Path(result["files"]["report.html"])
        page = html.read_text()
        self.assertIn("&lt;/script&gt;", page)
        self.assertIn("重置视角", page)
        self.assertIn("default-src 'none'", page)
        self.assertEqual(page.count("</script>"), 2)
        self.assertTrue(call("verify_report", folder=str(html.parent), **self.args)["verified"])
        subprocess.run([sys.executable, "-I", result["files"]["analysis.py"], self.file],
                       capture_output=True, timeout=5, check=True)
        html.write_text(page.replace("重置视角", "changed"))
        call("verify_report", folder=str(html.parent), error=True, **self.args)
        self.file.write_text("x,y,z\n1,2,3\n")
        call("create_3d_plot", error=True, z="z", **params)

    def test_3d_sampling(self):
        self.file.write_text("x,y,z\n" + "".join(f"{i},1,2\n" for i in range(2101)))
        result = call("create_3d_plot", expected_sha256=self.inspect()["sha256"], x="x", y="y", z="z", **self.args)
        self.assertEqual((result["n"], result["plotted"]), (2101, 2000))
        self.assertEqual(result["ranges"][0], [0, 2100])
        self.assertTrue(call("verify_report", folder=str(Path(result["files"]["report.html"]).parent), **self.args)["verified"])

    def test_recovery_and_arguments(self):
        bad, large, good = rpc("science", "{", "a" * 40000 + json.dumps(request("ping")), request("ping"))
        self.assertIn("error", bad)
        self.assertIn("error", large)
        self.assertEqual(good["result"], {})
        call("inspect_dataset", path="relative.csv", error=True)
        call("inspect_dataset", **self.args, code="1+2", error=True)
        call("search_papers", "literature", query="example", limit=True, error=True)
        call("lookup_doi", "literature", doi="https://example.org", error=True)

    def test_complete_pairs_and_reproduction(self):
        self.assertEqual(self.inspect()["columns"][1], {"name": "y", "blank": 1, "numeric": 4, "other": 1})
        result = self.report(x="x")
        self.assertAlmostEqual(result["pearson_r"], -1)
        self.assertEqual(result["excluded"], {"blank": 2, "non_numeric_or_non_finite": 1})
        self.assertEqual(result["y"], {"n": 3, "mean": 4, "min": 2, "max": 6, "median": 4, "sample_sd": 2})
        files = {k: Path(v) for k, v in result["files"].items()}
        folder = files["run.json"].parent
        self.assertEqual(set(folder.iterdir()), set(files.values()))
        self.assertNotEqual(self.report(x="x")["files"], result["files"])
        subprocess.run([sys.executable, "-I", files["analysis.py"], self.file], check=True, timeout=10)
        files["analysis.py"].write_text("raise Exception('saved code should never run')")
        self.assertTrue(call("verify_report", folder=str(folder), **self.args)["verified"])
        files["figure.svg"].write_text("<svg/>")
        self.assertIn("differ", call("verify_report", folder=str(folder), **self.args, error=True))
        files["run.json"].write_text('{"version":1}')
        call("verify_report", folder=str(folder), **self.args, error=True)

    def test_groups_distribution_and_escaping(self):
        self.file.write_text('y,site\n1,"<script>&"\n2,"<script>&"\n3,B\n4,C\n')
        result = self.report(group="site")
        self.assertEqual(result["groups"]["<script>&"]["mean"], 1.5)
        self.assertIsNone(result["groups"]["B"]["sample_sd"])
        ElementTree.parse(result["files"]["figure.svg"])
        html = Path(result["files"]["report.html"]).read_text()
        self.assertNotIn("<script>", html)
        self.assertIn("&lt;script&gt;&amp;", html)
        self.assertEqual(self.report()["histogram"], [2, 2])

    def test_tsv_and_constant_series(self):
        path = self.file.with_suffix(".tsv")
        self.args["path"] = str(path)
        path.write_text("x\ty\n1\t5\n2\t5\n")
        self.assertIsNone(self.report(x="x")["pearson_r"])
        self.assertEqual(self.report()["histogram"], [2])
        path.write_text("x\ty\n10000000000000000\t1\n10000000000000002\t3\n")
        self.assertAlmostEqual(self.report(x="x")["pearson_r"], 1)

    def test_changed_input_and_bad_data_leave_no_output(self):
        digest = self.inspect()["sha256"]
        self.file.write_text("x,y\n2,1\n")
        call("create_report", expected_sha256=digest, **self.args, y="y", error=True)
        self.report(group="x", x="x", error=True)
        self.report(x="absent", error=True)
        for invalid in ["x,x\n1,2", "x,y\n1", 'x,y\n1,"2', "x,y\n", "x,\n1,3", "x,y\n1,1e400"]:
            self.file.write_text(invalid)
            if "1e400" in invalid:
                self.report(error=True)
            else:
                call("inspect_dataset", **self.args, error=True)
        self.assertEqual(list(self.file.parent.iterdir()), [self.file])

    def test_plot_limit_does_not_sample_statistics(self):
        self.file.write_text("x,y\n" + "".join(f"{i},{i}\n" for i in range(3001)))
        result = self.report(x="x")
        self.assertEqual(result["y"]["mean"], 1500)
        self.assertEqual(result["plotted"], 2000)
        self.assertEqual(Path(result["files"]["figure.svg"]).read_text().count("<circle"), 2000)

    def test_language(self):
        result = self.report(language="zh-CN")
        self.assertIn("统计摘要", Path(result["files"]["report.html"]).read_text(encoding="utf-8"))
        self.report(language="other", error=True)

    def test_crossref_query_and_doi(self):
        item = {"DOI": "10.1234/ABC", "title": ["Solar flux"], "published": {"date-parts": [[2024]]},
                "author": [{"given": "A", "family": "Lee"}]}
        with patch.object(literature, "fetch", return_value={"items": [item]}) as fetch:
            hit = literature.invoke("search_papers", {"query": "solar & wind"})["records"][0]
            params = parse_qs(urlsplit(fetch.call_args.args[0]).query)
            self.assertEqual(params["query.bibliographic"], ["solar & wind"])
            self.assertIn("type:journal-article", params["filter"][0])
            self.assertEqual(hit["year"], 2024)
            self.assertEqual(hit["authors"], ["A Lee"])
        with patch.object(literature, "fetch", return_value=item) as fetch:
            lookup = literature.invoke("lookup_doi", {"doi": "https://doi.org/10.1234/abc"})
            fetch.assert_called_once_with("/works/10.1234%2Fabc")
            self.assertEqual(lookup["records"], [hit])
            with self.assertRaises(ValueError):
                literature.invoke("lookup_doi", {"doi": "10.1234/def"})


if __name__ == "__main__":
    unittest.main()
